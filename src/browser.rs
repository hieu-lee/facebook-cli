use crate::cdp::{Cdp, Res};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Mutex;

pub const INJECT: &str = concat!(
    include_str!("../js/lib.js"),
    ";\n",
    include_str!("../js/msg.js"),
    ";\n",
    include_str!("../js/feed.js"),
    ";\n",
    include_str!("../js/ops.js"),
    ";\n",
    include_str!("../js/act.js"),
    ";\n",
    include_str!("../js/social.js"),
    ";\n",
    include_str!("../js/page.js")
);

pub struct Tab {
    pub target: String,
    pub session: String,
    home: std::sync::Weak<Browser>,
    armed: bool,
    /// browser generation when handed out (see `Browser::generation`)
    gen_at: u64,
    /// what the tab last showed (e.g. "messages"); lets ops reuse a warm page
    pub kind: String,
    /// this page uses Messenger, so the parked pages stay awake (see `Parked`)
    messenger: std::sync::atomic::AtomicBool,
    /// when it went into the pool
    parked: tokio::time::Instant,
    permit: Option<tokio::sync::OwnedSemaphorePermit>,
    context: Option<StoryContext>,
}

impl Tab {
    #[cfg(all(test, target_os = "linux"))]
    pub fn for_bench(session: &str) -> Tab {
        Tab {
            target: String::new(),
            session: session.into(),
            home: std::sync::Weak::new(),
            armed: false,
            gen_at: 0,
            kind: String::new(),
            messenger: Default::default(),
            parked: tokio::time::Instant::now(),
            permit: None,
            context: None,
        }
    }

    pub fn story_connection(&self) -> Option<Arc<Cdp>> {
        self.context.as_ref().map(|context| context.cdp.clone())
    }
}

struct StoryContext {
    id: String,
    cdp: Arc<Cdp>,
    armed: bool,
}

impl Drop for StoryContext {
    fn drop(&mut self) {
        if self.armed {
            self.cdp.close();
        }
    }
}

/// A tab that is dropped while an op still holds it (cancel/timeout/panic) may be mid-script: close it.
impl Drop for Tab {
    fn drop(&mut self) {
        if self.armed
            && let Some(b) = self.home.upgrade()
        {
            let target = std::mem::take(&mut self.target);
            let session = std::mem::take(&mut self.session);
            let messenger = self.messenger.load(std::sync::atomic::Ordering::SeqCst);
            let context_owned = self.context.is_some();
            tokio::spawn(async move {
                b.forget(&session, messenger).await;
                b.owned.lock().await.remove(&target);
                if !context_owned {
                    let _ = b
                        .cdp
                        .call(None, "Target.closeTarget", json!({"targetId":target}))
                        .await;
                }
            });
        }
    }
}

pub static UA: std::sync::OnceLock<String> = std::sync::OnceLock::new();

/// Whether the browser runs on macOS, which need not be the system of the daemon.
pub fn on_mac() -> bool {
    UA.get().is_some_and(|ua| ua.contains("Macintosh"))
}

pub fn evaluation_result(r: &Value) -> Res<&Value> {
    if let Some(ex) = r.get("exceptionDetails") {
        let msg = ex["exception"]["description"]
            .as_str()
            .or(ex["text"].as_str())
            .unwrap_or("js exception");
        return Err(format!("js: {msg}"));
    }
    Ok(&r["result"])
}

pub struct Browser {
    pub cdp: Arc<Cdp>,
    slots: Arc<tokio::sync::Semaphore>,
    /// set once this browser is known to hold a Facebook login
    pub session_ok: std::sync::atomic::AtomicBool,
    /// a page showed the login form: the imported session was revoked or expired
    pub stale_session: std::sync::atomic::AtomicBool,
    /// bumped when the logged-in account changes: tabs checked out before must not go back to the pool
    pub generation: std::sync::atomic::AtomicU64,
    /// this browser was launched with a visible window (`login --visible`)
    pub visible: std::sync::atomic::AtomicBool,
    idle: Mutex<Vec<Tab>>,
    /// see `park_busy`
    busy: Mutex<Option<Tab>>,
    owned: Mutex<HashMap<String, Option<String>>>,
    parked: Mutex<Parked>,
}

/// Messenger's worker is shared by every Facebook page of the browser. While another page that
/// takes part in it is frozen it can wait for that page forever, and the inbox stays an empty
/// shell: "no chat list" until a restart (live 2026-12-30). So parked pages sleep only while no
/// page uses Messenger, and pages that something else put to sleep are woken for it too.
#[derive(Default)]
struct Parked {
    /// sessions of the pages that should sleep
    sessions: HashSet<String>,
    /// how many pages use Messenger now
    messenger: usize,
}

const MAX_IDLE: usize = 6;
/// Warm pages of another kind left alone by `acquire_kind`.
const KEEP_WARM: usize = 3;
/// A frozen page misses what happens meanwhile: after this long it is loaded again.
const WARM_FOR: Duration = Duration::from_secs(60);
const LIFECYCLE_TIMEOUT: Duration = Duration::from_secs(5);

impl Browser {
    pub async fn init(cdp: Arc<Cdp>, _requested_visible: bool) -> Arc<Browser> {
        // What we attached to may be an older process (daemon restarted, relay dropped): its real
        // mode decides, not what was asked for. Headless Chrome announces itself in its user agent.
        let mut visible = false;
        if let Ok(v) = cdp.call(None, "Browser.getVersion", json!({})).await
            && let Some(ua) = v["userAgent"].as_str()
        {
            visible = !ua.contains("HeadlessChrome");
            let _ = UA.set(ua.replace("HeadlessChrome", "Chrome"));
        }
        // not for the visible login browser: its Facebook tab is the one the user is typing into
        if !visible
            && crate::connect::managed()
            && let Ok(r) = cdp.call(None, "Target.getTargets", json!({})).await
        {
            // a previous connection (daemon crash, dead relay) may have left tabs behind: they are all ours
            for t in r["targetInfos"].as_array().into_iter().flatten() {
                if is_facebook_page(t) {
                    let id = t["targetId"].as_str().unwrap_or("");
                    let _ = cdp
                        .call(None, "Target.closeTarget", json!({"targetId": id}))
                        .await;
                }
            }
        }
        let b = Self::new(cdp);
        b.visible
            .store(visible, std::sync::atomic::Ordering::SeqCst);
        b
    }

    pub fn new(cdp: Arc<Cdp>) -> Arc<Browser> {
        let tabs = std::env::var("FB_TABS")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(10);
        // "Leave site?" / alert dialogs would freeze a tab (e.g. navigating away from a filled composer)
        let (c, mut ev) = (Arc::downgrade(&cdp), cdp.subscribe());
        tokio::spawn(async move {
            while let Ok(e) = ev.recv().await {
                if e.method == "Page.javascriptDialogOpening" {
                    // weak: this task must not keep a dead connection alive
                    let Some(c) = c.upgrade() else { break };
                    let _ = c
                        .call(
                            e.session.as_deref(),
                            "Page.handleJavaScriptDialog",
                            json!({"accept":true}),
                        )
                        .await;
                }
            }
        });
        Arc::new(Browser {
            cdp,
            slots: Arc::new(tokio::sync::Semaphore::new(tabs)),
            session_ok: Default::default(),
            stale_session: Default::default(),
            generation: Default::default(),
            visible: Default::default(),
            idle: Mutex::new(Vec::new()),
            busy: Mutex::new(None),
            owned: Mutex::new(HashMap::new()),
            parked: Mutex::default(),
        })
    }

    pub async fn acquire(self: &Arc<Self>) -> Res<Tab> {
        self.acquire_kind("").await
    }

    /// Like `acquire`, but prefers an idle tab last released as `kind`. A tab of another kind is a
    /// warm page that takes seconds to load again: it is only taken once several are idle. A page that
    /// slept too long comes back without its kind, so the caller loads it again.
    pub async fn acquire_kind(self: &Arc<Self>, kind: &str) -> Res<Tab> {
        let permit = self
            .slots
            .clone()
            .acquire_owned()
            .await
            .map_err(|e| e.to_string())?;
        loop {
            let popped = {
                let mut idle = self.idle.lock().await;
                match idle.iter().rposition(|t| t.kind == kind) {
                    Some(i) => Some(idle.remove(i)),
                    None if idle.len() < KEEP_WARM => None,
                    None => Some(idle.remove(0)),
                }
            };
            let Some(mut t) = popped else {
                break;
            };
            // armed while probing: if this future is cancelled, the tab is closed instead of leaked
            t.armed = true;
            // pooled tabs are frozen (see release_as): wake this one before
            // probing, or the probe itself would stall on a frozen page
            let thawed = self.set_lifecycle(&t, false).await.is_ok();
            let alive = thawed
                && self
                    .cdp
                    .call(
                        Some(&t.session),
                        "Runtime.evaluate",
                        json!({"expression":"1"}),
                    )
                    .await
                    .is_ok();
            // a tab pooled before an account change shows the old account: drop it, never restamp it
            let current = t.gen_at == self.generation.load(std::sync::atomic::Ordering::SeqCst);
            if alive && current {
                if t.parked.elapsed() > WARM_FOR {
                    t.kind.clear();
                }
                t.permit = Some(permit);
                // a warm inbox is used as it is, without `goto`
                if t.kind.starts_with("messages") {
                    self.use_messenger(&t, true).await;
                }
                return Ok(t);
            }
            // dead page (renderer crash): close its target so it is not orphaned
            self.close(t).await;
        }
        self.new_tab(Some(permit)).await
    }

    /// A fresh tab (optionally holding a `FB_TABS` slot). Creation runs in its own task, which also
    /// owns the slot: if the caller is cancelled the task still finishes, and the guard inside it
    /// closes the target and frees the slot.
    pub async fn new_tab(
        self: &Arc<Self>,
        permit: Option<tokio::sync::OwnedSemaphorePermit>,
    ) -> Res<Tab> {
        let me = self.clone();
        tokio::spawn(async move {
            // no inner timeout: cancelling here could drop the createTarget reply and orphan the tab
            let mut tab = me.create_tab(None).await?;
            tab.permit = permit;
            Ok(tab)
        })
        .await
        .map_err(|e| e.to_string())?
    }

    pub async fn new_story_tab(self: &Arc<Self>) -> Res<Tab> {
        self.story_tab(None).await
    }

    pub async fn acquire_story_tab(self: &Arc<Self>) -> Res<Tab> {
        let permit = self
            .slots
            .clone()
            .acquire_owned()
            .await
            .map_err(|e| e.to_string())?;
        self.story_tab(Some(permit)).await
    }

    async fn story_tab(
        self: &Arc<Self>,
        permit: Option<tokio::sync::OwnedSemaphorePermit>,
    ) -> Res<Tab> {
        let me = self.clone();
        tokio::spawn(async move {
            let owner = tokio::time::timeout(Duration::from_secs(10), crate::connect::attach())
                .await
                .map_err(|_| "connecting story session timed out".to_string())?
                .ok_or("could not connect a story session")?;
            let created = tokio::time::timeout(
                Duration::from_secs(10),
                owner.call(
                    None,
                    "Target.createBrowserContext",
                    json!({"disposeOnDetach":true}),
                ),
            )
            .await;
            let r = match created {
                Ok(Ok(result)) => result,
                Ok(Err(error)) => {
                    owner.close();
                    return Err(error);
                }
                Err(_) => {
                    owner.close();
                    return Err("creating story session timed out".into());
                }
            };
            let id = r["browserContextId"]
                .as_str()
                .ok_or("no story browser context")?
                .to_owned();
            let context = StoryContext {
                id,
                cdp: owner,
                armed: true,
            };
            let setup = async {
                let cookies = crate::session::fb_cookies(&me.cdp, false).await?;
                let cookies: Vec<_> = cookies
                    .iter()
                    .filter(|c| {
                        let domain = c["domain"].as_str().unwrap_or("").trim_start_matches('.');
                        (domain == "facebook.com" || domain.ends_with(".facebook.com"))
                            && c["partitionKey"].is_null()
                            && c["partitionKeyOpaque"] != true
                    })
                    .collect();
                if !cookies.iter().any(|c| crate::session::is_login_cookie(c)) {
                    return Err(crate::session::NOT_LOGGED_IN.into());
                }
                let params: Vec<_> = cookies
                    .into_iter()
                    .map(crate::session::cookie_param)
                    .collect();
                context
                    .cdp
                    .call(
                        None,
                        "Storage.setCookies",
                        json!({"browserContextId":context.id,"cookies":params}),
                    )
                    .await?;
                Ok::<(), String>(())
            };
            tokio::time::timeout(Duration::from_secs(10), setup)
                .await
                .map_err(|_| "preparing story session timed out".to_string())??;
            let mut tab =
                tokio::time::timeout(Duration::from_secs(10), me.create_tab(Some(context)))
                    .await
                    .map_err(|_| "creating story tab timed out".to_string())??;
            tab.permit = permit;
            Ok(tab)
        })
        .await
        .map_err(|e| e.to_string())?
    }

    async fn create_tab(self: &Arc<Self>, context: Option<StoryContext>) -> Res<Tab> {
        let params = match &context {
            Some(context) => {
                json!({"url":"about:blank","newWindow":true,"browserContextId":context.id})
            }
            None => json!({"url":"about:blank","newWindow":true}),
        };
        let r = self.cdp.call(None, "Target.createTarget", params).await?;
        let target = r["targetId"].as_str().ok_or("no targetId")?.to_string();
        self.owned
            .lock()
            .await
            .insert(target.clone(), context.as_ref().map(|c| c.id.clone()));
        // the guard exists before the next await, so cancellation closes the target
        let mut tab = Tab {
            target,
            session: String::new(),
            home: Arc::downgrade(self),
            armed: true,
            gen_at: self.generation.load(std::sync::atomic::Ordering::SeqCst),
            kind: String::new(),
            messenger: Default::default(),
            parked: tokio::time::Instant::now(),
            permit: None,
            context,
        };
        // bounded once the guard exists: a stalled setup closes the target and frees the slot
        let setup = async {
            let r = self
                .cdp
                .call(
                    None,
                    "Target.attachToTarget",
                    json!({"targetId":tab.target,"flatten":true}),
                )
                .await?;
            tab.session = r["sessionId"].as_str().ok_or("no sessionId")?.to_string();
            let s = Some(tab.session.as_str());
            let _ = tokio::join!(
                self.cdp.call(s, "Page.enable", json!({})),
                self.cdp.call(
                    s,
                    "Emulation.setFocusEmulationEnabled",
                    json!({"enabled":true})
                ),
                self.cdp.call(
                    s,
                    "Page.addScriptToEvaluateOnNewDocument",
                    json!({"source":INJECT})
                ),
                self.cdp.call(
                    s,
                    "Emulation.setUserAgentOverride",
                    json!({"userAgent":UA.get().cloned().unwrap_or_default()})
                ),
            );
            Ok::<(), String>(())
        };
        tokio::time::timeout(std::time::Duration::from_secs(30), setup)
            .await
            .map_err(|_| "setting up a tab timed out".to_string())??;
        Ok(tab)
    }

    /// Close every pooled tab (their pages belong to a previous login).
    pub async fn close_idle(&self) {
        self.generation
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let mut tabs: Vec<Tab> = std::mem::take(&mut *self.idle.lock().await);
        tabs.extend(self.busy.lock().await.take());
        for t in tabs {
            self.close(t).await;
        }
    }

    /// Close the pooled tabs of one kind: what they show is known to be outdated.
    pub async fn close_kind(&self, kind: &str) {
        let outdated: Vec<Tab> = self
            .idle
            .lock()
            .await
            .extract_if(.., |t| t.kind == kind)
            .collect();
        for t in outdated {
            self.close(t).await;
        }
    }

    pub async fn idle_count(&self) -> usize {
        self.idle.lock().await.len()
    }

    pub async fn release(&self, t: Tab) {
        self.release_as(t, "").await
    }

    pub async fn release_as(&self, mut t: Tab, kind: &str) {
        // stays armed, and keeps its slot, until the tab is in the pool: a
        // release cancelled while it awaits Chrome or the lock closes the tab
        // instead of leaking it. A tab from before an account change shows the previous login.
        if self.stale(&t) {
            self.close(t).await;
            return;
        }
        t.kind = kind.to_string();
        if self.idle.lock().await.len() >= MAX_IDLE {
            self.close(t).await;
            return;
        }
        // Freeze the parked page: Facebook tabs run heavy timers, and
        // the browser is launched with background throttling disabled,
        // so an unfrozen pooled tab burns CPU the whole time it waits.
        // acquire_kind unfreezes before use; a frozen tab that Chrome
        // discards meanwhile is caught by the probe there.
        if self.set_lifecycle(&t, true).await.is_err() {
            self.close(t).await;
            return;
        }
        self.use_messenger(&t, false).await;
        let mut idle = self.idle.lock().await;
        // close_idle bumps the generation before it drains the pool, so a
        // tab that passes this check under the lock is still found by it
        if idle.len() < MAX_IDLE && !self.stale(&t) {
            t.armed = false;
            t.permit = None;
            t.parked = tokio::time::Instant::now();
            idle.push(t);
            return;
        }
        drop(idle);
        self.close(t).await;
    }

    fn stale(&self, t: &Tab) -> bool {
        t.gen_at != self.generation.load(std::sync::atomic::Ordering::SeqCst)
    }

    /// Park a tab whose page is still doing work Facebook started (a PIN
    /// restore that keeps verifying). It stays active, since a frozen page
    /// would stop the restore, and out of the pool, since reuse would
    /// navigate it away. Only one is kept: a newer one replaces it.
    pub async fn park_busy(&self, mut t: Tab) {
        t.permit = None;
        let mut busy = self.busy.lock().await;
        // close_idle bumps the generation before it takes this slot, so a tab
        // that passes the check here is still found by it
        if self.stale(&t) {
            drop(busy);
            self.close(t).await;
            return;
        }
        t.armed = false;
        let old = busy.replace(t);
        drop(busy);
        if let Some(old) = old {
            self.close(old).await;
        }
    }

    pub async fn close(&self, mut t: Tab) {
        // cancelled in here, `Drop` does what is left
        t.armed = true;
        self.parked.lock().await.sessions.remove(&t.session);
        self.use_messenger(&t, false).await;
        let permit = t.permit.take();
        self.owned.lock().await.remove(&t.target);
        if let Some(mut context) = t.context.take() {
            // from here the context's own guard is the one that cleans up
            t.armed = false;
            let _ = tokio::time::timeout(
                Duration::from_secs(4),
                context.cdp.call(
                    None,
                    "Target.disposeBrowserContext",
                    json!({"browserContextId":context.id}),
                ),
            )
            .await;
            context.armed = false;
            context.cdp.close();
            drop(permit);
        } else {
            drop(permit);
            let _ = self
                .cdp
                .call(None, "Target.closeTarget", json!({"targetId":t.target}))
                .await;
            t.armed = false;
        }
    }

    pub async fn close_all(&self) {
        let ids: Vec<_> = self.owned.lock().await.drain().collect();
        for (id, context) in ids {
            let (method, params) = match context {
                Some(context) => (
                    "Target.disposeBrowserContext",
                    json!({"browserContextId":context}),
                ),
                None => ("Target.closeTarget", json!({"targetId":id})),
            };
            let _ = self.cdp.call(None, method, params).await;
        }
    }

    pub async fn goto(&self, t: &Tab, url: &str) -> Res<()> {
        self.use_messenger(t, is_messenger(url)).await;
        let mut rx = self.cdp.subscribe();
        let r = self
            .cdp
            .call(Some(&t.session), "Page.navigate", json!({"url":url}))
            .await?;
        if let Some(e) = r.get("errorText").and_then(Value::as_str) {
            return Err(format!("navigate: {e}"));
        }
        // a fragment-only change stays in the same document: no load event will ever come
        let Some(loader) = r.get("loaderId").and_then(Value::as_str) else {
            return self.check_logged_in(t).await;
        };
        // the page being left (a new tab's blank one) can still report that it finished loading
        let mut arrived = false;
        let deadline = tokio::time::sleep(Duration::from_secs(30));
        tokio::pin!(deadline);
        // events can be lost when many tabs are busy: now and then, look instead
        let every = Duration::from_secs(2);
        let mut look = tokio::time::interval_at(tokio::time::Instant::now() + every, every);
        loop {
            tokio::select! {
                ev = rx.recv() => match ev {
                    Ok(ev) if ev.session.as_deref() == Some(&t.session) => match ev.method.as_str() {
                        "Page.frameNavigated" => arrived |= ev.params["frame"]["loaderId"] == loader,
                        "Page.domContentEventFired" if arrived => return self.check_logged_in(t).await,
                        _ => {}
                    },
                    Ok(_) => {}
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {}
                    Err(_) => return Err("chrome connection closed".into()),
                },
                _ = look.tick() => if self.shows(t, loader).await {
                    return self.check_logged_in(t).await;
                },
                _ = &mut deadline => return self.check_logged_in(t).await,
            }
        }
    }

    /// Has the document that `loader` names replaced the old one, and is it parsed?
    async fn shows(&self, t: &Tab, loader: &str) -> bool {
        let tree = self
            .cdp
            .call(Some(&t.session), "Page.getFrameTree", json!({}))
            .await;
        tree.is_ok_and(|tree| tree["frameTree"]["frame"]["loaderId"] == loader)
            && self
                .eval(t, "document.readyState!=='loading'")
                .await
                .is_ok_and(|parsed| parsed == Value::Bool(true))
    }

    /// After loading a Facebook page: the login form means the session is gone.
    async fn check_logged_in(&self, t: &Tab) -> Res<()> {
        let out = self
            .eval(t, "(location.hostname==='facebook.com'||location.hostname.endsWith('.facebook.com'))&&(!!document.querySelector('input[name=pass]')||/^\\/(?:login(?:\\.php)?|checkpoint)(?:\\/|$)/.test(location.pathname))")
            .await
            .unwrap_or(Value::Bool(false));
        if out == Value::Bool(true) {
            if t.context.is_some() {
                return Err("story session was rejected or challenged by Facebook".into());
            }
            self.session_ok
                .store(false, std::sync::atomic::Ordering::SeqCst);
            self.stale_session
                .store(true, std::sync::atomic::Ordering::SeqCst);
            return Err(crate::session::NOT_LOGGED_IN.into());
        }
        Ok(())
    }

    pub async fn eval(&self, t: &Tab, expr: &str) -> Res<Value> {
        let mut r = self
            .cdp
            .call(
                Some(&t.session),
                "Runtime.evaluate",
                json!({"expression":expr,"awaitPromise":true,"returnByValue":true}),
            )
            .await?;
        evaluation_result(&r)?;
        // move the value out: it can be megabytes
        Ok(r.get_mut("result")
            .and_then(|result| result.get_mut("value"))
            .map(Value::take)
            .unwrap_or(Value::Null))
    }

    /// `eval` for a large `expr` that needs no JSON escaping (no `"`, `\` or control characters),
    /// e.g. a base64 literal: it goes into the request frame as is.
    pub async fn eval_unescaped(&self, t: &Tab, expr: &str) -> Res<Value> {
        debug_assert!(expr.bytes().all(|c| c >= 0x20 && c != b'"' && c != b'\\'));
        let r = self
            .cdp
            .call_json(
                Some(&t.session),
                "Runtime.evaluate",
                &[
                    "{\"expression\":\"",
                    expr,
                    "\",\"awaitPromise\":true,\"returnByValue\":true}",
                ],
            )
            .await?;
        Ok(evaluation_result(&r)?
            .get("value")
            .cloned()
            .unwrap_or(Value::Null))
    }

    pub async fn insert_text(&self, t: &Tab, text: &str) -> Res<()> {
        self.cdp
            .call(Some(&t.session), "Input.insertText", json!({"text":text}))
            .await
            .map(|_| ())
    }

    /// Freeze or unfreeze a tab's page: a frozen page runs no timers and
    /// renders nothing, so a parked background tab costs no CPU. A browser
    /// that answers with an error leaves the page as it was and is ignored,
    /// but one that never answers is an `Err`: the caller must retire the
    /// tab, since its state is unknown.
    ///
    /// Focus emulation keeps a page visible, and Chrome does not freeze a
    /// visible page: it accepts the request and goes on drawing 60 frames a
    /// second. So the emulated focus goes first, and comes back last.
    pub async fn set_lifecycle(&self, t: &Tab, frozen: bool) -> Res<()> {
        let mut parked = self.parked.lock().await;
        if frozen {
            parked.sessions.insert(t.session.clone());
            if parked.messenger > 0 {
                return Ok(());
            }
        } else {
            parked.sessions.remove(&t.session);
        }
        self.lifecycle(&t.session, frozen).await
    }

    async fn lifecycle(&self, session: &str, frozen: bool) -> Res<()> {
        let state = if frozen { "frozen" } else { "active" };
        tokio::time::timeout(LIFECYCLE_TIMEOUT, async {
            for (method, params) in lifecycle_calls(frozen) {
                let _ = self.cdp.call(Some(session), method, params).await;
            }
        })
        .await
        .map_err(|_| format!("page did not answer the {state} lifecycle request"))
    }

    /// Note whether `t` uses Messenger: a page that starts to wakes the parked pages, and
    /// they go back to sleep after the last one.
    async fn use_messenger(&self, t: &Tab, on: bool) {
        use std::sync::atomic::Ordering::SeqCst;
        if t.messenger.load(SeqCst) == on {
            return;
        }
        // marked under the lock: a command cancelled while it waits here must not be counted out
        let mut parked = self.parked.lock().await;
        if t.messenger.swap(on, SeqCst) != on {
            self.count_messenger(&mut parked, on).await;
        }
    }

    async fn count_messenger(&self, parked: &mut Parked, on: bool) {
        parked.messenger = if on {
            parked.messenger + 1
        } else {
            parked.messenger.saturating_sub(1)
        };
        // every new Messenger page wakes them again: the one before may have been cancelled halfway
        if on || parked.messenger == 0 {
            if on {
                self.wake_strangers().await;
            }
            for session in &parked.sessions {
                // one that does not answer is retired when it is next used
                let _ = self.lifecycle(session, !on).await;
            }
        }
    }

    /// Wake the Facebook pages that are not this backend's: one left by an earlier backend, or a
    /// tab Chrome put to sleep. In the user's own browser they cannot be told apart, so none is
    /// closed.
    async fn wake_strangers(&self) {
        let targets = tokio::time::timeout(
            Duration::from_secs(2),
            self.cdp.call(None, "Target.getTargets", json!({})),
        )
        .await;
        let Ok(Ok(r)) = targets else { return };
        let owned = self.owned.lock().await.clone();
        for t in r["targetInfos"].as_array().into_iter().flatten() {
            let id = t["targetId"].as_str().unwrap_or("");
            if !is_facebook_page(t) || owned.contains_key(id) {
                continue;
            }
            let attach = json!({"targetId": id, "flatten": true});
            let attached = tokio::time::timeout(
                Duration::from_secs(2),
                self.cdp.call(None, "Target.attachToTarget", attach),
            )
            .await;
            let Ok(Ok(a)) = attached else { continue };
            let session = a["sessionId"].as_str().unwrap_or("");
            let _ = tokio::time::timeout(
                Duration::from_secs(2),
                self.cdp.call(
                    Some(session),
                    "Page.setWebLifecycleState",
                    json!({"state": "active"}),
                ),
            )
            .await;
            let detach = json!({"sessionId": session});
            let _ = tokio::time::timeout(
                Duration::from_secs(2),
                self.cdp.call(None, "Target.detachFromTarget", detach),
            )
            .await;
        }
    }

    /// A page is closing: it neither sleeps nor uses Messenger any more.
    async fn forget(&self, session: &str, messenger: bool) {
        let mut parked = self.parked.lock().await;
        parked.sessions.remove(session);
        if messenger {
            self.count_messenger(&mut parked, false).await;
        }
    }

    pub async fn key(&self, t: &Tab, key: &str, code: &str, vk: u32, modifiers: u32) -> Res<()> {
        let key = if modifiers & 8 != 0 && key.len() == 1 {
            const LOWER: &str = "abcdefghijklmnopqrstuvwxyz1234567890-=[]\\;',./`";
            const UPPER: &str = "ABCDEFGHIJKLMNOPQRSTUVWXYZ!@#$%^&*()_+{}|:\"<>?~";
            LOWER.find(key).map(|i| &UPPER[i..i + 1]).unwrap_or(key)
        } else {
            key
        };
        let text = (modifiers & 7 == 0 && (key.len() == 1 || key == "Enter"))
            .then_some(if key == "Enter" { "\r" } else { key });
        let commands = crate::keys::commands(on_mac(), code, modifiers)?;
        for ty in [
            if text.is_some() {
                "keyDown"
            } else {
                "rawKeyDown"
            },
            "keyUp",
        ] {
            let mut params = json!({"type":ty,"key":key,"code":code,"windowsVirtualKeyCode":vk,"nativeVirtualKeyCode":vk,"modifiers":modifiers});
            if ty == "keyDown" {
                params["text"] = json!(text);
            }
            if ty != "keyUp" && !commands.is_empty() {
                params["commands"] = json!(commands);
            }
            self.cdp
                .call(Some(&t.session), "Input.dispatchKeyEvent", params)
                .await?;
        }
        Ok(())
    }
}

impl Browser {
    pub async fn mouse(
        &self,
        t: &Tab,
        ty: &str,
        x: f64,
        y: f64,
        button: &str,
        clicks: u32,
    ) -> Res<()> {
        self.cdp
            .call(
                Some(&t.session),
                "Input.dispatchMouseEvent",
                json!({"type":ty,"x":x,"y":y,"button":button,"buttons":if ty == "mousePressed" { 1 } else { 0 },"clickCount":clicks,"pointerType":"mouse"}),
            )
            .await
            .map(|_| ())
    }

    pub async fn hover(&self, t: &Tab, x: f64, y: f64) -> Res<()> {
        self.mouse(t, "mouseMoved", x, y, "none", 0).await
    }

    pub async fn click(&self, t: &Tab, x: f64, y: f64) -> Res<()> {
        self.mouse(t, "mouseMoved", x, y, "none", 0).await?;
        self.mouse(t, "mousePressed", x, y, "left", 1).await?;
        self.mouse(t, "mouseReleased", x, y, "left", 1).await
    }
}

/// A `Target.getTargets` entry that is a tab showing Facebook or Messenger.
fn is_facebook_page(t: &Value) -> bool {
    let url = t["url"].as_str().unwrap_or("");
    t["type"] == "page" && (url.contains("facebook.com") || url.contains("messenger.com"))
}

/// Any of Messenger's pages: the inbox or one conversation.
fn is_messenger(url: &str) -> bool {
    url.split("facebook.com/")
        .nth(1)
        .is_some_and(|path| path.split(['/', '?', '#']).next() == Some("messages"))
}

#[tokio::test]
async fn a_cancelled_command_leaves_the_messenger_count_right() {
    use futures_util::{SinkExt, StreamExt};
    use tokio_tungstenite::tungstenite::Message;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    // a Chrome that answers every command with nothing
    tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
        while let Some(Ok(Message::Text(text))) = ws.next().await {
            let v: Value = serde_json::from_str(text.as_str()).unwrap();
            let reply = json!({"id": v["id"], "result": {}}).to_string();
            let _ = ws.send(Message::text(reply)).await;
        }
    });
    let tcp = tokio::net::TcpStream::connect(addr).await.unwrap();
    let cdp = Cdp::connect(tcp, &format!("ws://{addr}/")).await.unwrap();
    let b = Browser::new(cdp);
    let tab = |name: &str| Tab {
        target: name.into(),
        session: name.into(),
        home: Arc::downgrade(&b),
        armed: true,
        gen_at: 0,
        kind: String::new(),
        messenger: Default::default(),
        parked: tokio::time::Instant::now(),
        permit: None,
        context: None,
    };
    let short = Duration::from_millis(50);
    let (first, second) = (tab("first"), tab("second"));
    b.use_messenger(&first, true).await;

    let busy = b.parked.lock().await;
    let cancelled = tokio::time::timeout(short, b.use_messenger(&second, true)).await;
    assert!(cancelled.is_err());
    drop(busy);
    drop(second);
    tokio::time::sleep(short * 4).await;
    // a use never counted is not subtracted
    assert_eq!(b.parked.lock().await.messenger, 1);

    let busy = b.parked.lock().await;
    let cancelled = tokio::time::timeout(short, b.close(first)).await;
    assert!(cancelled.is_err());
    drop(busy);
    tokio::time::sleep(short * 4).await;
    // a cancelled close still ends the use
    assert_eq!(b.parked.lock().await.messenger, 0);
}

#[test]
fn messenger_pages_are_told_from_other_pages() {
    assert!(is_messenger("https://www.facebook.com/messages/t/"));
    assert!(is_messenger("https://www.facebook.com/messages/e2ee/t/9/"));
    assert!(is_messenger("https://www.facebook.com/messages"));
    assert!(!is_messenger("https://www.facebook.com/a/posts/1?next=/messages/"));
    assert!(!is_messenger("about:blank"));
}

fn lifecycle_calls(frozen: bool) -> [(&'static str, Value); 2] {
    let focus = (
        "Emulation.setFocusEmulationEnabled",
        json!({"enabled": !frozen}),
    );
    let state = |state: &str| ("Page.setWebLifecycleState", json!({"state": state}));
    if frozen {
        [focus, state("frozen")]
    } else {
        [state("active"), focus]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_loses_its_emulated_focus_before_it_is_frozen() {
        let focus = |on: bool| ("Emulation.setFocusEmulationEnabled", json!({"enabled": on}));
        let state = |state: &str| ("Page.setWebLifecycleState", json!({"state": state}));
        assert_eq!(lifecycle_calls(true), [focus(false), state("frozen")]);
        assert_eq!(lifecycle_calls(false), [state("active"), focus(true)]);
    }
    use std::sync::Mutex as StdMutex;

    /// Fake Chrome that numbers its targets T1, T2, ... and never answers
    /// one kind of lifecycle request (and answers the `slow_state` one only
    /// after 2s). Returns every `method:detail` it saw.
    async fn chrome_withholding(
        io: tokio::io::DuplexStream,
        withheld_state: &'static str,
        slow_state: &'static str,
    ) -> Arc<StdMutex<Vec<String>>> {
        use futures_util::{SinkExt, StreamExt};
        use tokio_tungstenite::tungstenite::Message;
        let log = Arc::new(StdMutex::new(Vec::new()));
        let seen = log.clone();
        tokio::spawn(async move {
            let mut ws = tokio_tungstenite::accept_async(io).await.unwrap();
            let mut created = 0;
            while let Some(Ok(Message::Text(text))) = ws.next().await {
                let req: Value = serde_json::from_str(text.as_str()).unwrap();
                let method = req["method"].as_str().unwrap();
                let detail = match method {
                    "Page.setWebLifecycleState" => req["params"]["state"].as_str(),
                    "Target.closeTarget" => req["params"]["targetId"].as_str(),
                    _ => None,
                };
                if let Some(detail) = detail {
                    seen.lock().unwrap().push(format!("{method}:{detail}"));
                }
                if method == "Page.navigate" && req["params"]["url"] != "lost" {
                    // the blank page reports first; the requested one follows after 2s
                    let event = |method: &str, params: Value| {
                        Message::text(
                            json!({"method": method, "params": params, "sessionId": "S"})
                                .to_string(),
                        )
                    };
                    let reply = json!({"id": req["id"], "result": {"loaderId": "new"}});
                    let dcl = || event("Page.domContentEventFired", json!({}));
                    let frame = |id| event("Page.frameNavigated", json!({"frame":{"loaderId":id}}));
                    for message in [frame("old"), Message::text(reply.to_string()), dcl()] {
                        ws.send(message).await.unwrap();
                    }
                    tokio::time::sleep(Duration::from_secs(2)).await;
                    for message in [frame("new"), dcl()] {
                        ws.send(message).await.unwrap();
                    }
                    continue;
                }
                if req["params"]["url"] == "lost" {
                    // a navigation whose events never arrive
                    let reply = json!({"id": req["id"], "result": {"loaderId": "lost"}});
                    ws.send(Message::text(reply.to_string())).await.unwrap();
                    continue;
                }
                let result = match method {
                    "Page.getFrameTree" => json!({"frameTree":{"frame":{"loaderId":"lost"}}}),
                    "Runtime.evaluate"
                        if req["params"]["expression"] == "document.readyState!=='loading'" =>
                    {
                        json!({"result":{"value":true}})
                    }
                    "Page.setWebLifecycleState" if detail == Some(withheld_state) => continue,
                    "Page.setWebLifecycleState" if detail == Some(slow_state) => {
                        tokio::time::sleep(Duration::from_secs(2)).await;
                        json!({})
                    }
                    "Target.createTarget" => {
                        created += 1;
                        json!({"targetId": format!("T{created}")})
                    }
                    "Target.attachToTarget" => json!({"sessionId": "S"}),
                    _ => json!({}),
                };
                let reply = json!({"id": req["id"], "result": result});
                ws.send(Message::text(reply.to_string())).await.unwrap();
            }
        });
        log
    }

    async fn browser_with(
        withheld_state: &'static str,
        slow_state: &'static str,
    ) -> (Arc<Browser>, Arc<StdMutex<Vec<String>>>) {
        let (client_io, server_io) = tokio::io::duplex(1 << 20);
        let log = chrome_withholding(server_io, withheld_state, slow_state).await;
        let cdp = Cdp::connect(client_io, "ws://fixture.local/")
            .await
            .unwrap();
        (Browser::new(cdp), log)
    }

    async fn settle() {
        for _ in 0..40 {
            tokio::task::yield_now().await;
        }
    }

    fn calls(log: &Arc<StdMutex<Vec<String>>>) -> Vec<String> {
        log.lock().unwrap().clone()
    }

    #[tokio::test(start_paused = true)]
    async fn a_release_cancelled_during_the_freeze_closes_its_tab() {
        let (b, log) = browser_with("frozen", "").await;
        let t = b.acquire().await.unwrap();
        let cancelled = tokio::time::timeout(Duration::from_secs(1), b.release_as(t, "messages"));
        assert!(cancelled.await.is_err(), "the freeze request never answers");
        settle().await;
        assert_eq!(b.idle_count().await, 0);
        assert!(calls(&log).contains(&"Target.closeTarget:T1".to_string()));
    }

    #[tokio::test(start_paused = true)]
    async fn a_tab_that_ignores_the_freeze_is_closed_not_pooled() {
        let (b, log) = browser_with("frozen", "").await;
        let t = b.acquire().await.unwrap();
        b.release_as(t, "messages").await;
        assert_eq!(b.idle_count().await, 0);
        assert_eq!(
            calls(&log),
            ["Page.setWebLifecycleState:frozen", "Target.closeTarget:T1"]
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_pooled_tab_that_ignores_the_thaw_is_retired_for_a_new_one() {
        let (b, log) = browser_with("active", "").await;
        let t = b.acquire().await.unwrap();
        b.release_as(t, "messages").await;
        assert_eq!(b.idle_count().await, 1);
        let again = b.acquire_kind("messages").await.unwrap();
        assert_eq!(again.target, "T2");
        assert_eq!(b.idle_count().await, 0);
        assert!(calls(&log).contains(&"Target.closeTarget:T1".to_string()));
    }

    #[tokio::test(start_paused = true)]
    async fn navigation_waits_for_the_requested_page_not_the_one_being_left() {
        let (b, _log) = browser_with("", "").await;
        let t = b.acquire().await.unwrap();
        let start = tokio::time::Instant::now();
        b.goto(&t, "https://www.facebook.com/").await.unwrap();
        let waited = start.elapsed();
        assert!(waited >= Duration::from_secs(2) && waited < Duration::from_secs(3));
        let start = tokio::time::Instant::now();
        b.goto(&t, "lost").await.unwrap();
        assert!(
            start.elapsed() < Duration::from_secs(3),
            "lost events are made up for"
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_warm_page_is_kept_for_its_own_kind_until_several_are_idle() {
        let (b, _log) = browser_with("", "").await;
        let warm = b.acquire_kind("messages").await.unwrap();
        b.release_as(warm, "messages").await;
        let plain = b.acquire().await.unwrap();
        assert_eq!(plain.target, "T2");
        assert_eq!(b.acquire_kind("messages").await.unwrap().target, "T1");
        for kind in ["a", "b", "c"] {
            let t = b.new_tab(None).await.unwrap();
            b.release_as(t, kind).await;
        }
        assert_eq!(
            b.acquire().await.unwrap().target,
            "T3",
            "the oldest one goes"
        );
        b.close_kind("b").await;
        assert_eq!(b.idle_count().await, 1);
    }

    #[tokio::test(start_paused = true)]
    async fn a_page_that_slept_too_long_is_loaded_again() {
        let (b, _log) = browser_with("", "").await;
        for (slept, kind) in [(50, "messages"), (70, "")] {
            let t = b.acquire_kind("messages").await.unwrap();
            b.release_as(t, "messages").await;
            tokio::time::advance(Duration::from_secs(slept)).await;
            let again = b.acquire_kind("messages").await.unwrap();
            assert_eq!((again.target.as_str(), again.kind.as_str()), ("T1", kind));
            b.release_as(again, "messages").await;
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_busy_tab_stays_active_and_is_never_handed_out_again() {
        let (b, log) = browser_with("", "").await;
        let t = b.acquire().await.unwrap();
        b.park_busy(t).await;
        assert_eq!(b.idle_count().await, 0);
        assert_eq!(calls(&log), Vec::<String>::new());
        let next = b.acquire_kind("messages").await.unwrap();
        assert_eq!(next.target, "T2");
        // a newer busy tab replaces the older one, which is closed
        b.park_busy(next).await;
        assert_eq!(calls(&log), ["Target.closeTarget:T1"]);
        // an account change closes the busy tab too
        b.close_idle().await;
        assert_eq!(
            calls(&log),
            ["Target.closeTarget:T1", "Target.closeTarget:T2"]
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_release_keeps_its_slot_until_the_tab_is_pooled() {
        let (b, _log) = browser_with("", "frozen").await;
        let free = b.slots.available_permits();
        let t = b.acquire().await.unwrap();
        assert_eq!(b.slots.available_permits(), free - 1);
        let release = tokio::spawn({
            let b = b.clone();
            async move { b.release_as(t, "messages").await }
        });
        tokio::time::sleep(Duration::from_secs(1)).await;
        assert_eq!(b.slots.available_permits(), free - 1, "still freezing");
        release.await.unwrap();
        assert_eq!(b.slots.available_permits(), free);
        assert_eq!(b.idle_count().await, 1);
    }

    #[tokio::test(start_paused = true)]
    async fn an_account_change_during_the_freeze_closes_the_releasing_tab() {
        let (b, log) = browser_with("", "frozen").await;
        let t = b.acquire().await.unwrap();
        let release = tokio::spawn({
            let b = b.clone();
            async move { b.release_as(t, "messages").await }
        });
        tokio::time::sleep(Duration::from_secs(1)).await;
        b.close_idle().await;
        release.await.unwrap();
        assert_eq!(b.idle_count().await, 0);
        assert!(calls(&log).contains(&"Target.closeTarget:T1".to_string()));
    }
}
