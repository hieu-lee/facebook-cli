use crate::browser::{Browser, Tab};
use crate::cdp::Res;
use crate::daemon::{Daemon, Out};
use serde_json::{Value, json};
use std::time::{Duration, Instant};

#[derive(Clone, Debug)]
pub struct Chat {
    pub path: String,
    pub name: String,
    pub preview: String,
    pub time: String,
    pub unread: bool,
    pub group: bool,
    /// Facebook's own activity text for the chat ("Active now", "Active 5m ago"), empty when the row shows none.
    pub presence: String,
}

impl Chat {
    fn e2ee(&self) -> bool {
        self.path.contains("/e2ee/")
    }
}

/// How many chats a name lookup scans.
const RESOLVE_DEPTH: usize = 5000;
/// How long a cached chat list may be used to resolve a chat name.
const RESOLVE_TTL: Duration = Duration::from_secs(600);

fn flags(c: &Chat) -> String {
    let mut f = String::new();
    if c.unread {
        f.push('!');
    }
    if c.group {
        f.push('g');
    }
    if c.e2ee() {
        f.push('e');
    }
    if f.is_empty() {
        f.push('-');
    }
    f
}

/// `complete`: the scan actually reached the end of the chat list (not just a time budget or a
/// stall that gave up partway). Only then may "fewer rows than asked for" be read as "that is everything".
/// Scan the chat list grid on the tab's current page (inbox or archived view alike).
async fn scan_open_list(b: &Browser, t: &Tab, n: usize, archived: bool) -> Res<(Vec<Chat>, bool)> {
    let v = b
        .eval(
            t,
            &format!("window.__fb.chats({n},{archived}).then(JSON.stringify)"),
        )
        .await?;
    let v: Value = serde_json::from_str(v.as_str().unwrap_or("{}")).map_err(|e| e.to_string())?;
    if let Some(e) = v["err"].as_str() {
        return Err(e.to_string());
    }
    let list = v["chats"]
        .as_array()
        .map(|a| {
            a.iter()
                .map(|c| Chat {
                    path: c["href"].as_str().unwrap_or("").to_string(),
                    name: c["name"].as_str().unwrap_or("").to_string(),
                    preview: c["preview"].as_str().unwrap_or("").to_string(),
                    time: c["time"].as_str().unwrap_or("").to_string(),
                    unread: c["unread"] == Value::Bool(true),
                    group: c["group"] == Value::Bool(true),
                    presence: c["presence"].as_str().unwrap_or("").to_string(),
                })
                .collect()
        })
        .unwrap_or_default();
    Ok((list, v["complete"] == Value::Bool(true)))
}

async fn fetch_chats(b: &std::sync::Arc<Browser>, n: usize) -> Res<(Vec<Chat>, bool)> {
    let t = b.acquire_kind("messages").await?;
    let r = async {
        if t.kind != "messages" {
            b.goto(&t, "https://www.facebook.com/messages/t/").await?;
        }
        scan_open_list(b, &t, n, false).await
    }
    .await;
    b.release_as(t, if r.is_ok() { "messages" } else { "" })
        .await;
    r
}

/// Archived chats live on their own view, outside the inbox list and its cache.
/// Facebook retired the /messages/archived/ route (it serves the "content
/// isn't available" page), so the view is opened from the inbox through its
/// settings menu; arrival is proven by the pane itself (see F.openArchived),
/// never by the URL, which does not change.
async fn fetch_archived_chats(b: &std::sync::Arc<Browser>, n: usize) -> Res<(Vec<Chat>, bool)> {
    let t = b.acquire_kind("messages").await?;
    let r = async {
        b.goto(&t, "https://www.facebook.com/messages/").await?;
        let v = b
            .eval(&t, "window.__fb.openArchived().then(JSON.stringify)")
            .await?;
        let v: Value =
            serde_json::from_str(v.as_str().unwrap_or("{}")).map_err(|e| e.to_string())?;
        if let Some(e) = v["err"].as_str() {
            return Err(e.to_string());
        }
        let r = scan_open_list(b, &t, n, true).await;
        // The pane can fall back to the inbox mid-scan (its rows are then the
        // inbox's, under an archived label the caller trusts). Only trust the
        // rows while the pane still proves itself archived (BlindFB #27).
        let r = match r {
            Ok(list) => {
                let still = b
                    .eval(&t, "window.__fb.archivedArrived()")
                    .await
                    .unwrap_or_default();
                if still == Value::Bool(true) {
                    Ok(list)
                } else {
                    Err("the archived view closed before its list could be read".into())
                }
            }
            Err(e) => Err(e),
        };
        // leave the shared tab back on the inbox for its next user
        let _ = b.goto(&t, "https://www.facebook.com/messages/t/").await;
        r
    }
    .await;
    b.release_as(t, if r.is_ok() { "messages" } else { "" })
        .await;
    r
}

/// Chat list snapshot kept in memory and on disk so name lookups do not need a page load.
pub struct ChatCache {
    /// Facebook user id the list belongs to: a cache is only valid for the account that made it
    uid: String,
    at: Instant,
    /// how many chats were requested when it was fetched
    n: usize,
    /// the scan reached the true end of the chat list (see `fetch_chats`)
    complete: bool,
    list: Vec<Chat>,
}

impl ChatCache {
    pub fn load(path: &std::path::Path) -> Option<ChatCache> {
        let text = std::fs::read_to_string(path).ok()?;
        let age = std::fs::metadata(path)
            .ok()?
            .modified()
            .ok()?
            .elapsed()
            .unwrap_or_default();
        let mut lines = text.lines();
        let uid = lines.next()?.strip_prefix("#uid=")?.to_string();
        let n = lines.next()?.strip_prefix("#n=")?.parse().ok()?;
        // older cache files predate this header: absence means "not proven complete" (safe default)
        let complete = lines.next()?.strip_prefix("#complete=")? == "1";
        let list = lines
            .filter_map(|l| {
                let f: Vec<&str> = l.split('\t').collect();
                // cache files written before the presence field have 6 fields, not 7
                (f.len() == 6 || f.len() == 7).then(|| Chat {
                    path: f[0].into(),
                    name: f[1].into(),
                    time: f[2].into(),
                    unread: f[3] == "1",
                    group: f[4] == "1",
                    preview: f[5].into(),
                    presence: if f.len() == 7 { f[6].into() } else { String::new() },
                })
            })
            .collect();
        Some(ChatCache {
            uid,
            at: Instant::now().checked_sub(age).unwrap_or_else(Instant::now),
            n,
            complete,
            list,
        })
    }

    fn save(&self, path: &std::path::Path) {
        let mut s = format!(
            "#uid={}\n#n={}\n#complete={}\n",
            self.uid, self.n, self.complete as u8
        );
        for c in &self.list {
            let clean = |x: &str| x.replace(['\t', '\n'], " ");
            s.push_str(&format!(
                "{}\t{}\t{}\t{}\t{}\t{}\t{}\n",
                c.path,
                clean(&c.name),
                clean(&c.time),
                c.unread as u8,
                c.group as u8,
                clean(&c.preview),
                clean(&c.presence)
            ));
        }
        let _ = std::fs::write(path, s);
    }
}

/// Chats, newest first, and whether the scan behind them reached the true end of the list. Uses
/// the cache when it is younger than `max_age` and either deep enough or proven complete.
async fn chat_list(
    d: &Daemon,
    b: &std::sync::Arc<Browser>,
    n: usize,
    max_age: Duration,
) -> Res<(Vec<Chat>, bool, Duration)> {
    let requested = Instant::now();
    let uid = crate::ops::uid(d, b).await?;
    let usable = |c: &ChatCache, extra_fresh: bool| {
        c.uid == uid
            && (c.at.elapsed() <= max_age || (extra_fresh && c.at >= requested))
            && (c.n >= n || c.complete)
    };
    if let Some(c) = d.chat_cache.lock().await.as_ref()
        && usable(c, false)
    {
        return Ok((c.list.clone(), c.complete, c.at.elapsed()));
    }
    // one scan at a time: concurrent lookups share the first one's result
    let _scan = d.chat_scan.lock().await;
    // a scan that finished while we waited is fresh enough even for "no cache" requests
    if let Some(c) = d.chat_cache.lock().await.as_ref()
        && usable(c, true)
    {
        return Ok((c.list.clone(), c.complete, c.at.elapsed()));
    }
    let generation = b.generation.load(std::sync::atomic::Ordering::SeqCst);
    let (list, complete) = fetch_chats(b, n).await?;
    if b.generation.load(std::sync::atomic::Ordering::SeqCst) != generation {
        return Err("the account changed while chats were being read; try again".into());
    }
    let cache = ChatCache {
        uid,
        at: Instant::now(),
        n,
        complete,
        list: list.clone(),
    };
    cache.save(&d.chats_file());
    *d.chat_cache.lock().await = Some(cache);
    Ok((list, complete, Duration::ZERO))
}

/// One TSV field: tabs and newlines would split a record.
pub fn one_line(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn trunc(s: &str, n: usize) -> String {
    if s.chars().count() > n {
        s.chars().take(n).collect::<String>() + "…"
    } else {
        s.to_string()
    }
}

pub async fn chats(d: &Daemon, args: &[String], out: &Out) -> Res<()> {
    let a = crate::ops::parse(args, &[], &["unread", "archived", "active"])?;
    let n = a.n.unwrap_or(20);
    let only_unread = a.flag("unread");
    let only_active = a.flag("active");
    let q = (!a.pos.is_empty()).then(|| a.pos.join(" ").to_lowercase());
    let b = d.browser(out).await?;
    let want = if q.is_some() || only_unread || only_active {
        n.max(100)
    } else {
        n.max(30)
    };
    // archived chats are not in the inbox cache: always a fresh scan of the archived view
    let (list, _complete) = if a.flag("archived") {
        fetch_archived_chats(&b, want).await?
    } else {
        let (list, complete, _age) = chat_list(d, &b, want, Duration::ZERO).await?;
        (list, complete)
    };
    let mut shown = 0;
    for c in list {
        if only_unread && !c.unread {
            continue;
        }
        if only_active && c.presence.is_empty() {
            continue;
        }
        if let Some(q) = &q
            && !c.name.to_lowercase().contains(q)
        {
            continue;
        }
        if shown >= n {
            break;
        }
        shown += 1;
        out.line(format!(
            "{}\t{}\t{}\t{}\t{}\t{}",
            d.refs.put('c', &c.path),
            flags(&c),
            one_line(&c.time),
            one_line(&c.name),
            trunc(&one_line(&c.preview), 80),
            one_line(&c.presence)
        ));
    }
    Ok(())
}

/// `/messages/t/<id>` or `/messages/e2ee/t/<id>`: a specific conversation (not the inbox).
fn is_thread_path(p: &str) -> bool {
    // the pathname alone must name the thread: `/messages/t/?ref=x` is the inbox
    let path = p.split(['?', '#']).next().unwrap_or("");
    if path.contains('\\') || path.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return false;
    }
    let rest = path
        .strip_prefix("/messages/e2ee/t/")
        .or_else(|| path.strip_prefix("/messages/t/"));
    rest.is_some_and(|r| {
        let id = r.trim_matches('/');
        !id.is_empty() && !id.contains('/') && !crate::ops::is_dot_segment(id)
    })
}

/// profile path (/vanity or /profile.php?id=N) -> messenger thread path
fn thread_of_profile(p: &str) -> String {
    if p.starts_with("/messages/") {
        return p.to_string();
    }
    if let Some(id) = p.strip_prefix("/profile.php?id=") {
        return format!("/messages/t/{}/", id.split('&').next().unwrap_or(id));
    }
    // /people/Name-Slug/61512345678901/ -> the numeric id
    if let Some(rest) = p.strip_prefix("/people/")
        && let Some(id) = rest.trim_matches('/').rsplit('/').next()
        && !id.is_empty()
        && id.bytes().all(|c| c.is_ascii_digit())
    {
        return format!("/messages/t/{id}/");
    }
    format!("/messages/t/{}/", p.trim_matches('/'))
}

/// Messages go to people: a substring match may be the wrong chat (the chat list loads lazily, so
/// the exact name might not have been seen yet). Sending/removing needs an exact name, a ref, an id,
/// @person, or an explicit --fuzzy.
fn require_exact(d: &Daemon, t: &Resolved, spec: &str, fuzzy: bool) -> Res<()> {
    if t.exact || fuzzy {
        return Ok(());
    }
    Err(format!(
        "'{spec}' only partially matches '{}': use its ref ({}) or the exact name, or add --fuzzy",
        t.name.clone().unwrap_or_default(),
        d.refs.put('c', &t.path)
    ))
}

/// A resolved chat. `name` is set when it was found by name; `exact` is false for a substring match.
pub struct Resolved {
    pub path: String,
    pub name: Option<String>,
    pub exact: bool,
}

impl Resolved {
    fn path(path: String) -> Res<Resolved> {
        Ok(Resolved {
            path,
            name: None,
            exact: true,
        })
    }
}

pub async fn resolve(d: &Daemon, b: &std::sync::Arc<Browser>, spec: &str) -> Res<Resolved> {
    if let Some(p) = d.refs.get(spec) {
        return Resolved::path(thread_of_profile(&p));
    }
    if let Some(who) = spec.strip_prefix('@') {
        let path = thread_of_profile(&crate::ops::profile_path(d, b, who).await?);
        // `@.`/`@..` would normalize to the inbox: only a real thread path is a target
        if !is_thread_path(&path) {
            return Err(format!("not a valid person: @{who}"));
        }
        // `@vanity` / `@id` name exactly one account; `@First Last` is just the first search hit
        let direct = !who.is_empty()
            && who
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'.' || c == b'-');
        return Ok(Resolved {
            path,
            name: Some(format!("@{who}")),
            exact: direct,
        });
    }
    if spec.starts_with('/') || spec.starts_with("http") {
        let p = crate::ops::fb_path(spec).ok_or_else(|| format!("not a facebook url: {spec}"))?;
        // a profile or post page also has a comment box: never type a message into one
        if !is_thread_path(&p) {
            return Err(format!(
                "not a Messenger thread: {spec} (use a chat name, ref, id or @person)"
            ));
        }
        // navigate to the bare thread path (a query could change what opens)
        let bare = p.split(['?', '#']).next().unwrap_or("").to_string();
        return Resolved::path(bare);
    }
    if !spec.is_empty() && spec.bytes().all(|c| c.is_ascii_digit()) {
        return Resolved::path(format!("/messages/t/{spec}/"));
    }
    let q = spec.to_lowercase();
    // `trustworthy`: the scan proved it reached the true end of the list, so a unique exact match
    // cannot be hiding a duplicate further down that was never seen (a capped scan proves nothing).
    // Returns None when there is exactly one exact match but that could not be confirmed unique.
    let find = |list: &[Chat], trustworthy: bool| -> Option<(Vec<Chat>, bool)> {
        let exact: Vec<Chat> = list
            .iter()
            .filter(|c| c.name.to_lowercase() == q)
            .cloned()
            .collect();
        if exact.len() == 1 {
            return if trustworthy {
                Some((exact, true))
            } else {
                None
            };
        }
        Some((
            list.iter()
                .filter(|c| c.name.to_lowercase().contains(&q))
                .cloned()
                .collect(),
            false,
        ))
    };
    // the deep list: an exact name may sit below a partial match ("Alice Work" vs "Alice")
    let (list1, complete1, age1) = chat_list(d, b, RESOLVE_DEPTH, RESOLVE_TTL).await?;
    let trustworthy1 = complete1;
    let mut found = find(&list1, trustworthy1);
    // A rescan only helps when the first look was incomplete or its data is
    // old enough for a new chat to have appeared since. A complete scan that
    // just ran cannot gain entries from an immediate second pass, and on a
    // slow machine that second full scan is what pushes a name lookup past
    // the caller's timeout.
    let stale = !complete1 || age1 > Duration::from_secs(30);
    if stale && (matches!(&found, Some((hits, _)) if hits.is_empty()) || found.is_none()) {
        let (list2, complete2, _age2) = chat_list(d, b, RESOLVE_DEPTH, Duration::ZERO).await?;
        let trustworthy2 = complete2;
        found = find(&list2, trustworthy2);
    }
    // never guess at uniqueness: fail closed instead of risking the wrong recipient
    let (hits, exact) = found.ok_or_else(|| {
        format!("could not finish scanning your chat list to confirm '{spec}' is unique; try again, or use a ref/id")
    })?;
    match hits.len() {
        0 => Err(format!("no chat matches '{spec}' (try `fb chats`)")),
        1 => Ok(Resolved {
            path: hits[0].path.clone(),
            name: Some(hits[0].name.clone()),
            exact,
        }),
        _ => Err(format!(
            "ambiguous '{spec}': {}",
            hits.iter()
                .take(6)
                .map(|c| format!("{} ({})", c.name, d.refs.put('c', &c.path)))
                .collect::<Vec<_>>()
                .join(", ")
        )),
    }
}

async fn open_thread(b: &std::sync::Arc<Browser>, t: &Tab, path: &str) -> Res<()> {
    if t.kind == "messages"
        && b.eval(t, &format!("window.__fb.spaOpen({})", json!(path)))
            .await?
            == Value::Bool(true)
    {
        return Ok(());
    }
    b.goto(t, &format!("https://www.facebook.com{path}"))
        .await?;
    let ok = b.eval(t, "window.__fb.threadReady()").await?;
    if ok != Value::Bool(true) {
        return Err("thread did not load (e2ee chat locked? run `fb unlock`)".into());
    }
    // never type into a conversation we did not ask for (numeric ids only: vanity urls redirect)
    let want = path.trim_matches('/').rsplit('/').next().unwrap_or("");
    if !want.is_empty() && want.bytes().all(|c| c.is_ascii_digit()) {
        let at = b.eval(t, "location.pathname").await?;
        let at = at.as_str().unwrap_or("").trim_matches('/');
        if at.rsplit('/').next() != Some(want) {
            return Err(format!(
                "opened a different conversation than requested ({at})"
            ));
        }
    }
    Ok(())
}

pub async fn read(d: &Daemon, args: &[String], out: &Out) -> Res<()> {
    let a = crate::ops::parse(args, &[], &["all"])?;
    let all = a.flag("all");
    // --all: ask the page for everything; it scrolls to the start of the
    // conversation and reports whether it really got there (see msg.js)
    let n = if all { 1_000_000 } else { a.n.unwrap_or(20) };
    let spec = a.pos.join(" ");
    if spec.is_empty() {
        return Err("usage: read <chat> [-n N] [--all]".into());
    }
    let spec = spec.as_str();
    let b = d.browser(out).await?;
    let gen0 = b.generation.load(std::sync::atomic::Ordering::SeqCst);
    let target = resolve(d, &b, spec).await?;
    let path = target.path.clone();
    let t = b.acquire_kind("messages").await?;
    if b.generation.load(std::sync::atomic::Ordering::SeqCst) != gen0 {
        return Err(
            "the account changed while this command waited; nothing was done, try again".into(),
        );
    }
    let r = async {
        open_thread(&b, &t, &path).await?;
        let v = b
            .eval(&t, &format!("window.__fb.read({n}).then(JSON.stringify)"))
            .await?;
        let v: Value =
            serde_json::from_str(v.as_str().unwrap_or("{}")).map_err(|e| e.to_string())?;
        if let Some(e) = v["err"].as_str() {
            return Err(e.to_string());
        }
        for m in v["msgs"].as_array().cloned().unwrap_or_default() {
            if let Some(dt) = m["d"].as_str() {
                out.line(format!("# {dt}"));
                continue;
            }
            let mut text = m["text"].as_str().unwrap_or("").replace('\n', " ⏎ ");
            let att = m["att"].as_str().unwrap_or("");
            if !att.is_empty() {
                text = format!("[{att}] {text}").trim_end().to_string();
            }
            let re = m["re"].as_str().unwrap_or("");
            if !re.is_empty() {
                text.push_str(&format!(" {{{re}}}"));
            }
            out.line(format!(
                "{} {}: {}",
                m["t"].as_str().unwrap_or(""),
                m["from"].as_str().unwrap_or("?"),
                text
            ));
        }
        if all {
            // a #-line like the date breaks: callers showing a message list
            // can tell a full history from a budget-stopped one
            out.line(if v["complete"] == Value::Bool(true) {
                "# all"
            } else {
                "# more"
            });
        }
        Ok(())
    }
    .await;
    b.release_as(t, if r.is_ok() { "messages" } else { "" })
        .await;
    r
}

/// Insert the whole draft in one browser operation; no per-line focus races or round trips.
async fn type_text(b: &std::sync::Arc<Browser>, t: &Tab, text: &str) -> Res<()> {
    if b.eval(t, "window.__fb.focusComposer()").await? != Value::Bool(true) {
        return Err("no composer".into());
    }
    b.insert_text(t, text).await
}

/// Press Enter on what the composer holds and wait until our own new message shows up: `text`
/// verbatim, or (with `file`) a message carrying that attachment.
async fn submit(
    b: &std::sync::Arc<Browser>,
    t: &Tab,
    gen0: u64,
    out: &Out,
    text: &str,
    file: Option<&str>,
    wait_secs: u64,
) -> Res<()> {
    use std::sync::atomic::Ordering::SeqCst;
    if b.eval(t, "window.__fb.focusComposer()").await? != Value::Bool(true) {
        return Err("no composer".into());
    }
    if b.eval(t, "window.__fb.markSent()").await? != Value::Bool(true) {
        return Err("could not read the conversation; nothing more was sent".into());
    }
    // Marking may await history while a delayed restore modal steals focus.
    if b.eval(t, "window.__fb.focusComposer()").await? != Value::Bool(true) {
        return Err("no composer; nothing was sent".into());
    }
    if file.is_none()
        && b.eval(t, &format!("window.__fb.composerMatches({})", json!(text)))
            .await?
            != Value::Bool(true)
    {
        return Err(
            "draft changed; no text was sent; inspect the conversation before retrying".into(),
        );
    }
    if b.generation.load(SeqCst) != gen0 {
        return Err("the account changed while sending; nothing more was sent".into());
    }
    if out.cancelled() {
        return Err("cancelled by client; nothing more was sent".into());
    }
    b.key(t, "Enter", "Enter", 13, 0).await?;
    let mut pressed = Instant::now();
    let deadline = pressed + Duration::from_secs(wait_secs);
    let loose = file.is_some_and(|f| {
        let m = mime_of(f);
        m.starts_with("image/") || m.starts_with("video/")
    });
    let js = format!(
        "window.__fb.sentSince({},{},{})",
        json!(text),
        json!(file),
        loose
    );
    // our own outgoing message: an incoming one must not count as success
    while b.eval(t, &js).await? != Value::Bool(true) {
        if Instant::now() > deadline {
            return Err("not confirmed: the message did not show up as sent (timeout); check with `read` before retrying".into());
        }
        if out.cancelled() {
            return Err(
                "cancelled by client; check with `read` whether the last message went out".into(),
            );
        }
        // an attachment still sitting in the composer was never sent (Enter is ignored while it uploads)
        if let Some(f) = file
            && !out.cancelled()
            && pressed.elapsed() > Duration::from_secs(6)
            && b.eval(t, &format!("window.__fb.pendingFile({})", json!(f)))
                .await?
                == Value::Bool(true)
            // the client may have gone while that call was in flight
            && !out.cancelled()
        {
            b.key(t, "Enter", "Enter", 13, 0).await?;
            pressed = Instant::now();
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    Ok(())
}

/// `--nth N`: which duplicate `--match` names, counting from the newest
/// (0 = the newest match). Lets a client that shows the user a list act
/// on the exact copy the user picked.
fn nth_of(a: &crate::ops::Args) -> Res<usize> {
    match a.opt("nth") {
        None => Ok(0),
        Some(v) => v
            .parse::<usize>()
            .map_err(|_| "--nth must be a whole number".to_string()),
    }
}

pub async fn send(d: &Daemon, args: &[String], cwd: &str, out: &Out) -> Res<()> {
    let a = crate::ops::parse(args, &["file", "img", "match", "nth"], &["dry", "fuzzy"])?;
    let nth = nth_of(&a)?;
    let dry = a.flag("dry");
    // `--img` is the older name of `--file`; both attach any file, in the order given. Only the
    // metadata is checked here; each file is read when its turn comes (memory stays bounded).
    let mut files: Vec<(String, String)> = Vec::new();
    for (_, p) in a.opts.iter().filter(|(k, _)| k == "file" || k == "img") {
        let path = crate::proto::resolve_path(cwd, p);
        files.push((check_attachment(&path)?, path));
    }
    let (spec, text) = match a.pos.split_first() {
        Some((s, t)) => (s.as_str(), t.join(" ")),
        None => return Err("usage: send <chat> <text> [--file path]...".into()),
    };
    if text.trim().is_empty() && files.is_empty() {
        return Err("nothing to send".into());
    }
    let b = d.browser(out).await?;
    let gen0 = b.generation.load(std::sync::atomic::Ordering::SeqCst);
    // mutations hold the shared side of the account lock; an account import takes the exclusive side
    let _account = d.account.read().await;
    if b.generation.load(std::sync::atomic::Ordering::SeqCst) != gen0 {
        return Err(
            "the account changed while this command waited; nothing was done, try again".into(),
        );
    }
    let target = resolve(d, &b, spec).await?;
    require_exact(d, &target, spec, a.flag("fuzzy"))?;
    let path = target.path.clone();
    let t = b.acquire_kind("messages").await?;
    if b.generation.load(std::sync::atomic::Ordering::SeqCst) != gen0 {
        return Err(
            "the account changed while this command waited; nothing was done, try again".into(),
        );
    }
    let r = async {
        open_thread(&b, &t, &path).await?;
        if dry {
            for (name, path) in &files {
                attach(&b, &t, name, &read_attachment(path)?).await?;
            }
            if !text.is_empty() {
                type_text(&b, &t, &text).await?;
            }
            let v = b.eval(&t, "window.__fb.draft()").await?;
            out.line(format!("dry: {}", v.as_str().unwrap_or("")));
            b.eval(&t, "window.__fb.clearDraft()").await?;
            return Ok(());
        }
        // `fb reply` is send with --match: quote the matched message above
        // the composer first; everything after is the ordinary send path.
        let mut replied = String::new();
        if let Some(m) = a.opt("match") {
            let info = b
                .eval(
                    &t,
                    &format!("window.__fb.msgReplyOpen({}, {})", json!(m), nth),
                )
                .await?;
            match &info {
                Value::String(e) => return Err(e.clone()),
                v => replied = v["text"].as_str().unwrap_or("").to_string(),
            }
        }
        // One message per file, then the text: every step must show up as exactly its own new outgoing
        // message, so a missing attachment can never be confirmed by another message.
        for (k, (name, path)) in files.iter().enumerate() {
            let step = async {
                attach(&b, &t, name, &read_attachment(path)?).await?;
                submit(&b, &t, gen0, out, "", Some(name), 120).await?;
                // reported as it happens: a later failure or timeout must not hide what already went out
                out.line(format!("sent file\t{}", one_line(name)));
                Ok::<(), String>(())
            };
            step.await
                .map_err(|e| format!(
                    "{e} ({k} of {} files confirmed sent; this file may or may not have gone out: check with `read` before retrying)",
                    files.len()
                ))?;
        }
        if !text.trim().is_empty() {
            let step = async {
                type_text(&b, &t, &text).await?;
                submit(&b, &t, gen0, out, &text, None, 20).await
            };
            step.await.map_err(|e| {
                if files.is_empty() {
                    e
                } else {
                    format!("{e} (the files were already sent)")
                }
            })?;
        }
        if !replied.is_empty() {
            out.line(format!("replied\t{}", one_line(&replied)));
        }
        match &target.name {
            Some(n) => out.line(format!("sent\t{n}")),
            None => out.line("sent"),
        }
        if !target.exact {
            out.err("note: matched by partial name; use a ref or the exact name to be sure\n");
        }
        Ok(())
    }
    .await;
    // a tab that may hold a draft (dry run, failed send) is discarded, never reused for the next send
    if r.is_ok() && !dry {
        b.release_as(t, "messages").await;
    } else {
        b.close(t).await;
    }
    r
}

/// Messenger refuses larger attachments.
const MAX_ATTACHMENT: usize = 25 * 1024 * 1024;
/// Base64 chunk size sent per CDP call (a multiple of 4: every chunk decodes on its own).
const CHUNK: usize = 3 * 1024 * 1024;

fn mime_of(name: &str) -> &'static str {
    match name
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_lowercase()
        .as_str()
    {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "heic" => "image/heic",
        "mp4" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "m4a" => "audio/mp4",
        "pdf" => "application/pdf",
        "zip" => "application/zip",
        "json" => "application/json",
        "txt" | "log" | "md" => "text/plain",
        "csv" => "text/csv",
        "doc" => "application/msword",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls" => "application/vnd.ms-excel",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "ppt" => "application/vnd.ms-powerpoint",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        _ => "application/octet-stream",
    }
}

/// A name made only of blanks / zero-width characters could never be found again to confirm the send.
fn has_visible_char(name: &str) -> bool {
    name.chars().any(|c| {
        !c.is_whitespace()
            && !c.is_control()
            && !matches!(
                c,
                '\u{034f}' | '\u{200b}'..='\u{200f}' | '\u{2060}'..='\u{2064}' | '\u{feff}'
            )
    })
}

/// Cheap checks before any browser work starts; returns the file name Messenger will show.
fn check_attachment(path: &str) -> Res<String> {
    let meta = std::fs::metadata(path).map_err(|e| format!("{path}: {e}"))?;
    if !meta.is_file() {
        return Err(format!("{path}: not a file"));
    }
    if meta.len() == 0 {
        return Err(format!("{path}: empty file"));
    }
    if meta.len() > MAX_ATTACHMENT as u64 {
        return Err(format!("{path}: larger than Messenger's 25MB limit"));
    }
    std::path::Path::new(path)
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|n| has_visible_char(n))
        .map(String::from)
        .ok_or_else(|| format!("{path}: unusable file name"))
}

/// The bytes, read through one bounded handle: a file that grew or vanished since the check is refused.
fn read_attachment(path: &str) -> Res<Vec<u8>> {
    use std::io::Read;
    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .and_then(|f| f.take(MAX_ATTACHMENT as u64 + 1).read_to_end(&mut bytes))
        .map_err(|e| format!("{path}: {e}"))?;
    if bytes.is_empty() || bytes.len() > MAX_ATTACHMENT {
        return Err(format!(
            "{path}: empty or larger than Messenger's 25MB limit"
        ));
    }
    Ok(bytes)
}

async fn attach(b: &std::sync::Arc<Browser>, t: &Tab, name: &str, bytes: &[u8]) -> Res<()> {
    use base64::Engine;
    let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
    b.eval(t, "window.__fb.upBegin()").await?;
    for chunk in b64.as_bytes().chunks(CHUNK) {
        // base64 is ASCII: the chunk is valid UTF-8 and needs no escaping beyond the JSON string
        let piece = std::str::from_utf8(chunk).unwrap_or_default();
        b.eval(t, &format!("window.__fb.upChunk({})", json!(piece)))
            .await?;
    }
    let js = format!(
        "window.__fb.attach({},{})",
        json!(name),
        json!(mime_of(name))
    );
    let r = b.eval(t, &js).await?;
    if r != Value::Bool(true) {
        return Err(format!("attach {name} failed: {r}"));
    }
    Ok(())
}

pub async fn unlock(d: &Daemon, args: &[String], out: &Out) -> Res<()> {
    let pin = args
        .first()
        .ok_or("usage: echo PIN | fb unlock -   (or FB_PIN=... fb unlock)")?;
    if pin.is_empty() || !pin.bytes().all(|c| c.is_ascii_digit()) {
        return Err("PIN must be digits".into());
    }
    let b = d.browser(out).await?;
    let t = b.acquire().await?;
    let r = async {
        b.goto(&t, "https://www.facebook.com/messages/t/").await?;
        if b.eval(&t, "window.__fb.pinFocus(20000)").await? != Value::Bool(true) {
            // The restore prompt is summoned by the messages page itself
            // (verified on the user's account, 2026-10-31: it reappears on
            // a fresh load even after being closed). One reload re-summons
            // it when the first load raced or the prompt was mid-dismissal.
            // facebook.com/secure-storage is NOT a fallback: on a real
            // account it redirects to an unrelated business Page.
            b.goto(&t, "https://www.facebook.com/messages/t/").await?;
            match b.eval(&t, "window.__fb.pinFocus(20000)").await? {
                Value::Bool(true) => {}
                Value::String(s) => Err(s)?,
                _ => Err("unexpected")?,
            }
        }
        // Type the PIN as real keystrokes, one digit at a time. A single
        // Input.insertText lands in only the first box of the surfaces that
        // give each digit its own field, and their per-box handlers advance
        // on key events insertText never sends — the PIN never arrived whole.
        for c in pin.chars() {
            let d = c as u32 - '0' as u32;
            b.key(&t, &c.to_string(), &format!("Digit{c}"), 48 + d, 0)
                .await?;
        }
        // Wait for the restore to actually finish (budget 4 minutes): the
        // PIN auto-submits into a "Verifying your PIN" state, and calling
        // that success early — then parking this tab frozen — kills the
        // restore mid-flight. 'VERIFYING' at budget end is not an error:
        // the PIN was accepted, Facebook is still working.
        match b.eval(&t, "window.__fb.pinDone(240000)").await? {
            Value::Bool(true) => {
                out.line("unlocked");
                Ok(false)
            }
            Value::String(s) if s == "VERIFYING" => {
                out.line("PIN accepted; Facebook is still restoring your chat history — it finishes in the background while BlindFB stays open");
                Ok(true)
            }
            Value::String(s) => Err(s),
            _ => Err("unexpected".into()),
        }
    }
    .await;
    // A still-verifying restore lives in this page: a frozen parked page
    // runs no timers or workers, so a verifying tab returns to the pool
    // live; every other outcome parks frozen as usual.
    if matches!(r, Ok(true)) {
        b.release_live(t).await;
    } else {
        b.release(t).await;
    }
    r.map(|_| ())
}

/// Remove (for everyone) your most recent message in a chat, optionally the latest one containing `--match`.
pub async fn unsend(d: &Daemon, args: &[String], out: &Out) -> Res<()> {
    let a = crate::ops::parse(args, &["match"], &["dry", "fuzzy"])?;
    let spec = a.pos.join(" ");
    if spec.is_empty() {
        return Err("usage: unsend <chat> [--match text] [--dry]".into());
    }
    let b = d.browser(out).await?;
    let gen0 = b.generation.load(std::sync::atomic::Ordering::SeqCst);
    // mutations hold the shared side of the account lock; an account import takes the exclusive side
    let _account = d.account.read().await;
    if b.generation.load(std::sync::atomic::Ordering::SeqCst) != gen0 {
        return Err(
            "the account changed while this command waited; nothing was done, try again".into(),
        );
    }
    let target = resolve(d, &b, &spec).await?;
    require_exact(d, &target, &spec, a.flag("fuzzy"))?;
    let t = b.acquire_kind("messages").await?;
    if b.generation.load(std::sync::atomic::Ordering::SeqCst) != gen0 {
        return Err(
            "the account changed while this command waited; nothing was done, try again".into(),
        );
    }
    let r = async {
        open_thread(&b, &t, &target.path).await?;
        let m = a.opt("match").unwrap_or("");
        let info = b
            .eval(&t, &format!("window.__fb.unsendOpen({})", json!(m)))
            .await?;
        let text = match &info {
            Value::String(e) => return Err(e.clone()),
            v => v["text"].as_str().unwrap_or("").to_string(),
        };
        if a.flag("dry") {
            out.line(format!("dry: would unsend\t{}", one_line(&text)));
            return Ok(false); // discard the tab: it has a dialog open
        }
        // last chance to stop: the confirm click cannot be undone
        if b.generation.load(std::sync::atomic::Ordering::SeqCst) != gen0 {
            return Err("the account changed meanwhile; nothing was removed".into());
        }
        if out.cancelled() {
            return Err("cancelled by client; nothing was removed".into());
        }
        match b.eval(&t, "window.__fb.unsendConfirm()").await? {
            Value::Bool(true) => {}
            Value::String(e) => return Err(e),
            other => return Err(format!("unexpected: {other}")),
        }
        out.line(format!("unsent\t{}", one_line(&text)));
        Ok(true)
    }
    .await;
    // the page may be left mid-dialog on failure or dry run: never reuse it
    if matches!(r, Ok(true)) {
        b.release_as(t, "messages").await;
    } else {
        b.close(t).await;
    }
    r.map(|_| ())
}

/// Archive a chat: move it from the inbox to the archived view. Acts on the
/// chat list, not an open thread, and proves the row left the inbox.
pub async fn archive(d: &Daemon, args: &[String], out: &Out) -> Res<()> {
    let a = crate::ops::parse(args, &[], &["dry", "fuzzy"])?;
    let spec = a.pos.join(" ");
    if spec.is_empty() {
        return Err("usage: archive <chat> [--dry]".into());
    }
    let b = d.browser(out).await?;
    let gen0 = b.generation.load(std::sync::atomic::Ordering::SeqCst);
    // mutations hold the shared side of the account lock; an account import takes the exclusive side
    let _account = d.account.read().await;
    if b.generation.load(std::sync::atomic::Ordering::SeqCst) != gen0 {
        return Err(
            "the account changed while this command waited; nothing was done, try again".into(),
        );
    }
    let target = resolve(d, &b, &spec).await?;
    require_exact(d, &target, &spec, a.flag("fuzzy"))?;
    let t = b.acquire_kind("messages").await?;
    if b.generation.load(std::sync::atomic::Ordering::SeqCst) != gen0 {
        return Err(
            "the account changed while this command waited; nothing was done, try again".into(),
        );
    }
    let name = target.name.clone().unwrap_or_default();
    let r = async {
        // the inbox grid is the target; a tab parked on the archived view or
        // outside Messenger must be brought back to the inbox first
        let at = b.eval(&t, "location.pathname").await?;
        let at = at.as_str().unwrap_or("");
        if !at.starts_with("/messages") || at.contains("archived") {
            b.goto(&t, "https://www.facebook.com/messages/t/").await?;
        }
        if b.generation.load(std::sync::atomic::Ordering::SeqCst) != gen0 {
            return Err("the account changed meanwhile; nothing was archived".into());
        }
        if out.cancelled() {
            return Err("cancelled by client; nothing was archived".into());
        }
        let v = b
            .eval(
                &t,
                &format!(
                    "window.__fb.archiveChat({}, {})",
                    json!(target.path),
                    a.flag("dry")
                ),
            )
            .await?;
        match &v {
            Value::String(e) => Err(e.clone()),
            v if v["dry"] == Value::Bool(true) => {
                out.line(format!("dry: would archive\t{}", one_line(&name)));
                Ok(false) // the menu was opened: never reuse this tab
            }
            v if v["ok"] == Value::Bool(true) => {
                out.line(format!("archived\t{}", one_line(&name)));
                Ok(true)
            }
            other => Err(format!("unexpected: {other}")),
        }
    }
    .await;
    // a failed or dry run may leave a menu open: never reuse the tab then
    if matches!(r, Ok(true)) {
        b.release_as(t, "messages").await;
    } else {
        b.close(t).await;
    }
    r.map(|_| ())
}

/// Delete a chat permanently from the inbox list. Acts on the
/// chat list, not an open thread, and proves the row left the inbox.
pub async fn deletechat(d: &Daemon, args: &[String], out: &Out) -> Res<()> {
    let a = crate::ops::parse(args, &[], &["dry", "fuzzy"])?;
    let spec = a.pos.join(" ");
    if spec.is_empty() {
        return Err("usage: deletechat <chat> [--dry]".into());
    }
    let b = d.browser(out).await?;
    let gen0 = b.generation.load(std::sync::atomic::Ordering::SeqCst);
    // mutations hold the shared side of the account lock; an account import takes the exclusive side
    let _account = d.account.read().await;
    if b.generation.load(std::sync::atomic::Ordering::SeqCst) != gen0 {
        return Err(
            "the account changed while this command waited; nothing was done, try again".into(),
        );
    }
    let target = resolve(d, &b, &spec).await?;
    require_exact(d, &target, &spec, a.flag("fuzzy"))?;
    let t = b.acquire_kind("messages").await?;
    if b.generation.load(std::sync::atomic::Ordering::SeqCst) != gen0 {
        return Err(
            "the account changed while this command waited; nothing was done, try again".into(),
        );
    }
    let name = target.name.clone().unwrap_or_default();
    let r = async {
        // the inbox grid is the target; a tab parked on the archived view or
        // outside Messenger must be brought back to the inbox first
        let at = b.eval(&t, "location.pathname").await?;
        let at = at.as_str().unwrap_or("");
        if !at.starts_with("/messages") || at.contains("archived") {
            b.goto(&t, "https://www.facebook.com/messages/t/").await?;
        }
        if b.generation.load(std::sync::atomic::Ordering::SeqCst) != gen0 {
            return Err("the account changed meanwhile; nothing was deleted".into());
        }
        if out.cancelled() {
            return Err("cancelled by client; nothing was deleted".into());
        }
        let v = b
            .eval(
                &t,
                &format!(
                    "window.__fb.deleteChat({}, {})",
                    json!(target.path),
                    a.flag("dry")
                ),
            )
            .await?;
        match &v {
            Value::String(e) => Err(e.clone()),
            v if v["dry"] == Value::Bool(true) => {
                out.line(format!("dry: would delete\t{}", one_line(&name)));
                Ok(false) // the menu was opened: never reuse this tab
            }
            v if v["ok"] == Value::Bool(true) => {
                out.line(format!("deleted\t{}", one_line(&name)));
                Ok(true)
            }
            other => Err(format!("unexpected: {other}")),
        }
    }
    .await;
    // a failed or dry run may leave a menu open: never reuse the tab then
    if matches!(r, Ok(true)) {
        b.release_as(t, "messages").await;
    } else {
        b.close(t).await;
    }
    r.map(|_| ())
}

/// Members of a group chat, read from the open thread's details panel.
/// Output mirrors `members` for groups: name, ref, role (admin or empty).
pub async fn chatmembers(d: &Daemon, args: &[String], out: &Out) -> Res<()> {
    let a = crate::ops::parse(args, &[], &[])?;
    let n = a.n.unwrap_or(200);
    let spec = a.pos.join(" ");
    if spec.is_empty() {
        return Err("usage: chatmembers <chat> [-n 200]".into());
    }
    let b = d.browser(out).await?;
    let gen0 = b.generation.load(std::sync::atomic::Ordering::SeqCst);
    let target = resolve(d, &b, &spec).await?;
    let path = target.path.clone();
    let t = b.acquire_kind("messages").await?;
    if b.generation.load(std::sync::atomic::Ordering::SeqCst) != gen0 {
        return Err(
            "the account changed while this command waited; nothing was done, try again".into(),
        );
    }
    let r = async {
        open_thread(&b, &t, &path).await?;
        let v = b
            .eval(&t, &format!("window.__fb.chatMembers({n}).then(JSON.stringify)"))
            .await?;
        let v: Value =
            serde_json::from_str(v.as_str().unwrap_or("{}")).map_err(|e| e.to_string())?;
        if let Some(e) = v["err"].as_str() {
            return Err(e.to_string());
        }
        for m in v["members"].as_array().cloned().unwrap_or_default() {
            let name = m["name"].as_str().unwrap_or("");
            let href = m["ref"].as_str().unwrap_or("");
            let p = href
                .strip_prefix("https://www.facebook.com")
                .unwrap_or(href);
            let ref_ = if p.starts_with('/') {
                d.refs.put('u', p)
            } else {
                p.to_owned()
            };
            out.line(format!(
                "{}\t{}\t{}",
                name.replace(['\t', '\n'], " "),
                ref_,
                m["role"].as_str().unwrap_or("")
            ));
        }
        Ok(())
    }
    .await;
    b.release_as(t, "messages").await;
    r
}

/// React to one message in a chat (the newest, or the newest containing
/// --match text). Mirrors unsend's shape: resolve, open, one JS step that
/// finds the message's toolbar and picks the emoji, verify by re-reading
/// the message's reactions inside that same step.
pub async fn msgreact(d: &Daemon, args: &[String], out: &Out) -> Res<()> {
    let a = crate::ops::parse(args, &["match", "nth"], &["fuzzy"])?;
    let nth = nth_of(&a)?;
    let (spec, reaction) = match a.pos.split_first() {
        Some((s, rest)) if rest.len() == 1 => (s.as_str(), rest[0].as_str()),
        _ => {
            return Err(
                "usage: msgreact <chat> <like|love|care|haha|wow|sad|angry> [--match text] [--nth n]".into(),
            );
        }
    };
    if !matches!(
        reaction,
        "like" | "love" | "care" | "haha" | "wow" | "sad" | "angry"
    ) {
        return Err(format!("unknown reaction: {reaction}"));
    }
    let b = d.browser(out).await?;
    let gen0 = b.generation.load(std::sync::atomic::Ordering::SeqCst);
    let _account = d.account.read().await;
    if b.generation.load(std::sync::atomic::Ordering::SeqCst) != gen0 {
        return Err(
            "the account changed while this command waited; nothing was done, try again".into(),
        );
    }
    let target = resolve(d, &b, spec).await?;
    require_exact(d, &target, spec, a.flag("fuzzy"))?;
    let t = b.acquire_kind("messages").await?;
    if b.generation.load(std::sync::atomic::Ordering::SeqCst) != gen0 {
        return Err(
            "the account changed while this command waited; nothing was done, try again".into(),
        );
    }
    let r = async {
        open_thread(&b, &t, &target.path).await?;
        let m = a.opt("match").unwrap_or("");
        let info = b
            .eval(
                &t,
                &format!(
                    "window.__fb.msgReact({}, {}, {})",
                    json!(m),
                    json!(reaction),
                    nth
                ),
            )
            .await?;
        let text = match &info {
            Value::String(e) => return Err(e.clone()),
            v => v["text"].as_str().unwrap_or("").to_string(),
        };
        out.line(format!("reacted\t{}", one_line(&text)));
        Ok(true)
    }
    .await;
    if matches!(r, Ok(true)) {
        b.release_as(t, "messages").await;
    } else {
        b.close(t).await;
    }
    r.map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn attachments_are_validated_before_any_browser_work() {
        let dir = std::env::temp_dir().join(format!("fb-att-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = |n: &str| dir.join(n).to_string_lossy().into_owned();
        std::fs::write(p("a.pdf"), b"%PDF").unwrap();
        std::fs::write(p("empty.txt"), b"").unwrap();
        assert_eq!(check_attachment(&p("a.pdf")).unwrap(), "a.pdf");
        assert_eq!(read_attachment(&p("a.pdf")).unwrap(), b"%PDF");
        assert!(
            check_attachment(&p("empty.txt"))
                .unwrap_err()
                .contains("empty")
        );
        assert!(read_attachment(&p("empty.txt")).is_err());
        assert!(check_attachment(&p("missing.bin")).is_err());
        assert!(read_attachment(&p("missing.bin")).is_err());
        assert!(
            check_attachment(&dir.to_string_lossy())
                .unwrap_err()
                .contains("not a file")
        );
        std::fs::remove_dir_all(&dir).unwrap();
        assert!(
            has_visible_char("\u{1f4ce}")
                && has_visible_char("a b")
                && has_visible_char("\u{20ac}")
        );
        assert!(
            !has_visible_char("   ")
                && !has_visible_char("\u{200b}\u{feff}")
                && !has_visible_char("")
        );
        assert_eq!(mime_of("Photo.JPG"), "image/jpeg");
        assert_eq!(mime_of("data.xyz"), "application/octet-stream");
        assert_eq!(mime_of("noext"), "application/octet-stream");
        assert_eq!(CHUNK % 4, 0);
    }

    #[test]
    fn only_specific_threads_are_valid_targets() {
        assert!(is_thread_path("/messages/t/123/"));
        assert!(is_thread_path("/messages/e2ee/t/9"));
        assert!(is_thread_path("/messages/t/some.vanity"));
        assert!(!is_thread_path("/messages/t/"));
        assert!(!is_thread_path("/messages/t/?ref=chat"));
        assert!(!is_thread_path("/messages/t/?folder=inbox"));
        assert!(!is_thread_path("/messages/t/../"));
        assert!(!is_thread_path("/messages/t/%2e%2e/"));
        assert!(!is_thread_path("/messages/t/1/2"));
        assert!(!is_thread_path("/messages/t/111\\..\\222"));
        assert!(!is_thread_path("/messages/t/1\t/2"));
        assert!(!is_thread_path(&thread_of_profile("/.")));
        assert!(!is_thread_path(&thread_of_profile("/..")));
        assert!(is_thread_path("/messages/t/123/?ref=x"));
        assert!(!is_thread_path("/messages/"));
        assert!(!is_thread_path("/messages/e2ee/t/"));
        assert!(!is_thread_path("/profile.php?id=1"));
    }

    #[test]
    fn thread_paths_from_profiles() {
        assert_eq!(
            thread_of_profile("/profile.php?id=123&sk=friends"),
            "/messages/t/123/"
        );
        assert_eq!(
            thread_of_profile("/some.vanity"),
            "/messages/t/some.vanity/"
        );
        assert_eq!(
            thread_of_profile("/messages/e2ee/t/9/"),
            "/messages/e2ee/t/9/"
        );
    }

    #[test]
    fn one_line_collapses_separators() {
        assert_eq!(
            one_line("first line\nsecond\tline  x"),
            "first line second line x"
        );
    }

    #[test]
    fn trunc_counts_chars_not_bytes() {
        assert_eq!(trunc("héllo wörld", 5), "héllo…");
        assert_eq!(trunc("short", 10), "short");
    }

    #[test]
    fn flags_encode_chat_kind() {
        let c = |path: &str, unread, group| Chat {
            path: path.into(),
            name: String::new(),
            preview: String::new(),
            time: String::new(),
            unread,
            group,
            presence: String::new(),
        };
        assert_eq!(flags(&c("/messages/t/1/", false, false)), "-");
        assert_eq!(flags(&c("/messages/e2ee/t/1/", true, false)), "!e");
        assert_eq!(flags(&c("/messages/t/1/", false, true)), "g");
    }
}
