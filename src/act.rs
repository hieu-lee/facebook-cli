use crate::browser::{Browser, Tab};
use crate::cdp::Res;
use crate::daemon::{Daemon, Out};
use crate::ops::{parse, resolve_post_strict};
use serde_json::{Value, json};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// Mutations must run as the account they were started for (a `login` may swap it while we queue).
pub(crate) fn same_account(b: &Browser, gen0: u64) -> Res<()> {
    if b.generation.load(std::sync::atomic::Ordering::SeqCst) == gen0 {
        Ok(())
    } else {
        Err("the account changed meanwhile; nothing was done, try again".into())
    }
}

pub(crate) fn ok(v: &Value) -> Res<()> {
    match v {
        Value::Bool(true) => Ok(()),
        Value::String(s) => Err(s.clone()),
        other => Err(format!("failed: {other}")),
    }
}

/// Run a command that changes something: in a tab of its own, as the account it was started for.
/// `run` gets the browser generation to check again right before the step that counts.
pub(crate) async fn on_page(
    d: &Daemon,
    out: &Out,
    run: impl AsyncFnOnce(&Arc<Browser>, &Tab, u64) -> Res<()>,
) -> Res<()> {
    let b = d.browser(out).await?;
    let gen0 = b.generation.load(std::sync::atomic::Ordering::SeqCst);
    // mutations hold the shared side of the account lock; an account import takes the exclusive side
    let _account = d.account.read().await;
    same_account(&b, gen0)?;
    let t = b.acquire().await?;
    let r = match same_account(&b, gen0) {
        Ok(()) => run(&b, &t, gen0).await,
        changed => changed,
    };
    b.release(t).await;
    r
}

pub fn mime_of(name: &str) -> &'static str {
    match name
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_lowercase()
        .as_str()
    {
        "png" => "image/png",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "mp4" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        "pdf" => "application/pdf",
        _ => "image/jpeg",
    }
}

pub fn file_arg(path: &str, cwd: &str) -> Res<(String, &'static str, Vec<u8>)> {
    let full = crate::proto::resolve_path(cwd, path);
    let bytes = std::fs::read(&full).map_err(|e| format!("{full}: {e}"))?;
    let name = std::path::Path::new(&full)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file")
        .to_string();
    let mime = mime_of(&name);
    Ok((name, mime, bytes))
}

pub(crate) async fn attach_files(
    b: &Browser,
    t: &Tab,
    files: &[(String, &'static str, Vec<u8>)],
) -> Res<()> {
    for (name, mime, bytes) in files {
        crate::messenger::upload(b, t, bytes).await?;
        ok(&b
            .eval(
                t,
                &format!("window.__fb.composeAttach({},{})", json!(name), json!(mime)),
            )
            .await?)?;
    }
    Ok(())
}

pub(crate) async fn type_into(b: &Browser, t: &Tab, text: &str) -> Res<()> {
    for (k, l) in text.split('\n').enumerate() {
        if k > 0 {
            b.key(t, "Enter", "Enter", 13, 8).await?;
        }
        if !l.is_empty() {
            b.insert_text(t, l).await?;
        }
    }
    Ok(())
}

pub async fn post(d: &Daemon, args: &[String], cwd: &str, out: &Out) -> Res<()> {
    let a = parse(args, &["img", "video", "to", "group", "share"], &["dry"])?;
    let text = a.pos.join(" ");
    let imgs = a.opts_all("img");
    let videos = a.opts_all("video");
    let group = a
        .opt("group")
        .map(|g| crate::ops::group_path(d, g))
        .transpose()?;
    let shared = match a.opt("share") {
        Some(post) => Some(resolve_post_strict(d, post).await?),
        None => None,
    };
    if text.is_empty() && imgs.is_empty() && videos.is_empty() && shared.is_none() {
        return Err("usage: post <text> [--img file]... [--video file]... [--to public|friends|me | --group <group>] | post [<text>] --share <post> [--to ...]".into());
    }
    if group.is_some() && (a.opt("to").is_some() || shared.is_some()) {
        return Err("--group cannot be combined with --to or --share".into());
    }
    if shared.is_some() && !(imgs.is_empty() && videos.is_empty()) {
        return Err("a shared post takes text only".into());
    }
    let audience = a.opt("to").map(|s| match s {
        "public" | "friends" | "me" => Ok(s.to_string()),
        _ => Err("--to must be public|friends|me".to_string()),
    });
    let audience = audience.transpose()?;
    // photos and videos ride the same composer file input
    let files: Vec<_> = imgs
        .iter()
        .chain(videos.iter())
        .map(|p| file_arg(p, cwd))
        .collect::<Res<_>>()?;
    let b = d.browser(out).await?;
    let gen0 = b.generation.load(std::sync::atomic::Ordering::SeqCst);
    // mutations hold the shared side of the account lock; an account import takes the exclusive side
    let _account = d.account.read().await;
    if b.generation.load(std::sync::atomic::Ordering::SeqCst) != gen0 {
        return Err(
            "the account changed while this command waited; nothing was done, try again".into(),
        );
    }
    let t = b.acquire().await?;
    same_account(&b, gen0)?;
    let r = async {
        let (page, open) = match (&shared, &group) {
            (Some(post), _) => (post.clone(), "window.__fb.shareOpen()"),
            (_, Some(group)) => (group.clone(), "window.__fb.composeOpen(true)"),
            _ => (
                crate::ops::profile_path(d, &b, "me").await?,
                "window.__fb.composeOpen()",
            ),
        };
        ok(&prepared(&b, &t, &page, open).await?)?;
        if !text.is_empty() {
            ok(&b.eval(&t, "window.__fb.composeFocus()").await?)?;
            type_into(&b, &t, &text).await?;
        }
        ok(&b.eval(&t, &format!("window.__fb.composeCheck({})", json!(text))).await?)?;
        attach_files(&b, &t, &files).await?;
        if let Some(aud) = &audience {
            ok(&b
                .eval(&t, &format!("window.__fb.composeAudience({})", json!(aud)))
                .await?)?;
        }
        if a.flag("dry") {
            out.line("dry: composer filled, not posted");
            return Ok(());
        }
        ok(&b.eval(&t, &format!("window.__fb.composePrepare({})", json!(text))).await?)?;
        let uid = crate::ops::uid(d, &b).await?;
        let home = group.clone().unwrap_or_else(|| format!("/{uid}"));
        let mut events = b.cdp.subscribe();
        b.cdp.call(Some(&t.session), "Network.enable", json!({"maxTotalBufferSize":4194304,"maxResourceBufferSize":2097152,"maxPostDataSize":1048576})).await?;
        // Last chance to stop, after all awaited capture setup and before pressing Post.
        let ready = same_account(&b, gen0).and_then(|()| {
            if out.cancelled() {
                Err("cancelled by client; nothing was posted".to_string())
            } else {
                Ok(())
            }
        });
        if let Err(e) = ready {
            let _ = b.cdp.call(Some(&t.session), "Network.disable", json!({})).await;
            return Err(e);
        }
        let receipt = async {
            let press = async { ok(&b.eval(&t, &format!("window.__fb.composePress({})", json!(text))).await?) };
            // Read the network events while Post is pressed: composePress can wait 90 s for the
            // dialog to close, and events left unread that long can overflow the queue. FB's
            // composer may also take minutes to answer on a slow connection, and giving up
            // early aborts the in-flight publish.
            let create = async {
                tokio::time::timeout(Duration::from_secs(90), created_post(&b, &t, &uid, &home, &mut events))
                    .await
                    .map_err(|_| "creation response timed out".to_string())?
            };
            let ((), created) = tokio::try_join!(press, create)?;
            let (published, path) = match created {
                Created::Story(path) => {
                    if !read_back(&b, &t, &path, &text, 15000).await? {
                        return Err("created post content could not be read back".into());
                    }
                    (true, Some(path))
                }
                Created::Pending(path) => {
                    let published = match &path {
                        Some(p) => published_soon(&b, &t, p, &text, out).await,
                        None => false,
                    };
                    (published, path)
                }
            };
            let held = published
                && group.is_some()
                && b.eval(&t, "window.__fb.awaitsApproval()").await? == Value::Bool(true);
            Ok((published && !held, path))
        }.await;
        let _ = b.cdp.call(Some(&t.session), "Network.disable", json!({})).await;
        let (verified, path) = receipt.map_err(|e: String| format!("post may have been published, but no verified receipt: {e}; inspect `fb posts {}` before retrying", group.as_deref().unwrap_or("me")))?;
        match path {
            Some(path) => {
                let status = if verified { "posted" } else { "pending" };
                out.line(format!("{status}\t{}\t{path}", d.refs.put('p', &path)));
            }
            None => out.line("pending"),
        }

        Ok(())
    }
    .await;
    b.release(t).await;
    r
}

/// Open a page and find or open a control on it with `js`, which must not change anything yet. Pressed
/// before the page is fully interactive, a button can make Facebook load another page instead, which
/// ends the script: try again.
pub(crate) async fn prepared(b: &Browser, t: &Tab, path: &str, js: &str) -> Res<Value> {
    let mut attempt = 0;
    loop {
        if crate::ops::is_post_path(path) {
            open_post(b, t, path).await?;
        } else {
            b.goto(t, &format!("https://www.facebook.com{path}"))
                .await?;
        }
        match b.eval(t, js).await {
            Err(e) if attempt < 2 && e.contains("navigated or closed") => attempt += 1,
            ready => return ready,
        }
    }
}

/// What a create response proves.
#[derive(Debug, PartialEq)]
enum Created {
    Story(String),
    /// Facebook accepted the post and publishes it later: the response has no story yet, only
    /// its future `story_id`. Facebook's composer calls this a pending post and waits for it.
    /// The path is None when the response names no post id.
    Pending(Option<String>),
}

/// A Facebook story id in clear: `S:_I<actor>:<post>:<post>`.
fn decoded_id(id: &str) -> String {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD
        .decode(id)
        .ok()
        .and_then(|b| String::from_utf8(b).ok())
        .unwrap_or_default()
}

fn id_actor(decoded: &str) -> Option<&str> {
    decoded.split(':').nth(1)?.strip_prefix("_I")
}

/// The post a pending response will become. `story_id` is base64 of `S:_I<actor>:...:<post>`.
fn future_post_path(story_id: &str, post_id: &Value, home: &str) -> Option<String> {
    let decoded = decoded_id(story_id);
    // The actor in it can be another number of the same account (seen live 2026-12-22), so it proves
    // nothing. The path is under `home`, the own profile or the group: reading it back proves the rest.
    id_actor(&decoded)?;
    let post = match post_id {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        _ => decoded.rsplit(':').next().unwrap_or("").to_string(),
    };
    let valid = !post.is_empty() && post.chars().all(|c| c.is_ascii_alphanumeric());
    valid.then(|| format!("{home}/posts/{post}"))
}

/// None means a transient failure: Facebook's composer resubmits those by itself.
fn parse_created(body: &str, uid: &str, home: &str) -> Res<Option<Created>> {
    let mut paths = std::collections::HashSet::new();
    let mut pending = None;
    for line in body
        .trim_start()
        .strip_prefix("for (;;);")
        .unwrap_or(body)
        .lines()
        .filter(|l| !l.trim().is_empty())
    {
        let value: Value = serde_json::from_str(line).map_err(|_| "invalid creation response")?;
        if let Some(errors) = value["errors"].as_array().filter(|e| !e.is_empty()) {
            if errors.iter().all(|e| e["is_transient"] == true) {
                return Ok(None);
            }
            return Err("Facebook rejected the creation request".into());
        }
        let create = &value["data"]["story_create"];
        let story = &create["story"];
        if story.is_null() {
            if let Some(id) = create["story_id"].as_str().filter(|id| !id.is_empty()) {
                pending = Some(future_post_path(id, &create["post_id"], home));
            }
            continue;
        }
        // not every response names the actor; the story id always holds it
        let id = decoded_id(story["id"].as_str().unwrap_or(""));
        let actor = [&story["default_actor"]["id"], &story["actors"][0]["id"]]
            .into_iter()
            .find_map(Value::as_str)
            .or_else(|| id_actor(&id));
        if actor != Some(uid) {
            return Err("creation actor mismatch".into());
        }
        let path = crate::ops::fb_path(story["url"].as_str().ok_or("created story URL missing")?)
            .filter(|p| crate::ops::is_post_path(p))
            .ok_or("invalid created story URL")?;
        paths.insert(path);
    }
    match (paths.len(), pending) {
        (1, _) => Ok(paths.into_iter().next().map(Created::Story)),
        (0, Some(path)) => Ok(Some(Created::Pending(path))),
        _ => Err("unique creation identity missing".into()),
    }
}

async fn created_post(
    b: &Browser,
    t: &Tab,
    uid: &str,
    home: &str,
    events: &mut tokio::sync::broadcast::Receiver<crate::cdp::Event>,
) -> Res<Created> {
    let mut request: Option<String> = None;
    loop {
        let event = match events.recv().await {
            Ok(event) => event,
            // Other tabs' events overflowed the queue; the creation answer may still come.
            Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
            Err(_) => return Err("creation events lost".into()),
        };
        if event.session.as_deref() != Some(&t.session) {
            continue;
        }
        let p = &event.params;
        let id = p["requestId"].as_str().unwrap_or("");
        if event.method == "Network.requestWillBeSent"
            && p["request"]["method"] == "POST"
            && crate::ops::fb_path(p["request"]["url"].as_str().unwrap_or(""))
                .is_some_and(|p| p.starts_with("/api/graphql/"))
            && p["request"]["postData"].as_str().is_some_and(|s| {
                s.split('&')
                    .any(|v| v == "fb_api_req_friendly_name=ComposerStoryCreateMutation")
            })
        {
            if request.as_deref().is_some_and(|old| old != id) {
                return Err("multiple creation requests".into());
            }
            request = Some(id.to_string());
        }
        if request.as_deref() != Some(id) {
            continue;
        }
        if event.method == "Network.loadingFailed" {
            // Facebook's composer may resubmit; the caller's timeout ends the wait if it does not.
            request = None;
            continue;
        }
        if event.method != "Network.loadingFinished" {
            continue;
        }
        let response = b
            .cdp
            .call(
                Some(&t.session),
                "Network.getResponseBody",
                json!({"requestId":id}),
            )
            .await?;
        let raw = response["body"].as_str().ok_or("creation body missing")?;
        let decoded;
        let body = if response["base64Encoded"] == true {
            use base64::Engine;
            decoded = String::from_utf8(
                base64::engine::general_purpose::STANDARD
                    .decode(raw)
                    .map_err(|_| "invalid creation body")?,
            )
            .map_err(|_| "invalid creation encoding")?;
            decoded.as_str()
        } else {
            raw
        };
        match parse_created(body, uid, home)? {
            Some(created) => return Ok(created),
            None => request = None,
        }
    }
}

/// Open the post and compare its rendered body with what was posted.
pub(crate) async fn read_back(b: &Browser, t: &Tab, path: &str, text: &str, ms: u32) -> Res<bool> {
    b.goto(t, &format!("https://www.facebook.com{path}"))
        .await?;
    let js = format!(
        "window.__fb.waitFor(()=>{{window.__fbFeed.expand();const r=window.__fb.postRoot(),want=window.__fb.clean({}),p=s=>s.replace(/\\n+/g,'\\n');return r&&(!want||p(window.__fb.postText(r.querySelector('[data-ad-rendering-role=story_message]')))===p(want))}},{ms})",
        json!(text)
    );
    Ok(b.eval(t, &js).await? == Value::Bool(true))
}

/// Wait for a pending post to appear on its own page (a redirect to the profile proves nothing).
/// Slower publishes, such as video encoding, are reported as `pending`.
async fn published_soon(b: &Browser, t: &Tab, path: &str, text: &str, out: &Out) -> bool {
    let poll = async {
        while !out.cancelled() {
            if read_back(b, t, path, text, 5000).await.unwrap_or(false)
                && on_post_page(b, t).await.unwrap_or(false)
            {
                return true;
            }
            tokio::time::sleep(Duration::from_secs(5)).await;
        }
        false
    };
    // a stalled page load must end in the known `pending` receipt, not the command's timeout
    tokio::time::timeout(Duration::from_secs(60), poll)
        .await
        .unwrap_or(false)
}

/// The address of a missing post can lead to a profile or a feed, whose first post is another one.
async fn on_post_page(b: &Browser, t: &Tab) -> Res<bool> {
    let at = b.eval(t, "location.pathname+location.search").await?;
    Ok(at.as_str().is_some_and(crate::ops::is_post_path))
}

async fn open_post(b: &Browser, t: &Tab, path: &str) -> Res<()> {
    b.goto(t, &format!("https://www.facebook.com{path}"))
        .await?;
    if b.eval(t, "window.__fb.postReady()").await? != Value::Bool(true)
        || !on_post_page(b, t).await?
    {
        return Err("post not found".into());
    }
    Ok(())
}

pub async fn delete(d: &Daemon, args: &[String], out: &Out) -> Res<()> {
    let a = parse(args, &[], &[])?;
    let spec = a.pos.first().ok_or("usage: delete <post>")?;
    let path = resolve_post_strict(d, spec).await?;
    let b = d.browser(out).await?;
    let gen0 = b.generation.load(std::sync::atomic::Ordering::SeqCst);
    // mutations hold the shared side of the account lock; an account import takes the exclusive side
    let _account = d.account.read().await;
    if b.generation.load(std::sync::atomic::Ordering::SeqCst) != gen0 {
        return Err(
            "the account changed while this command waited; nothing was done, try again".into(),
        );
    }
    let t = b.acquire().await?;
    same_account(&b, gen0)?;
    let r = async {
        ok(&prepared(&b, &t, &path, "window.__fb.postDeleteOpen()").await?)?;
        // last chance to stop: after the confirm click the post is gone
        same_account(&b, gen0)?;
        if out.cancelled() {
            return Err("cancelled by client; nothing was deleted".into());
        }
        ok(&b.eval(&t, "window.__fb.postDeleteConfirm()").await?)?;
        out.line("deleted");
        Ok(())
    }
    .await;
    b.release(t).await;
    r
}
/// Send a friend request from a profile page. Idempotent: an existing
/// friendship or a pending request is reported, not re-clicked.
pub async fn friend_add(d: &Daemon, args: &[String], out: &Out) -> Res<()> {
    let a = parse(args, &[], &[])?;
    let spec = a
        .pos
        .first()
        .ok_or("usage: friend-add <ref|url|@handle|id>")?;
    let b: Arc<Browser> = d.browser(out).await?;
    let gen0 = b.generation.load(std::sync::atomic::Ordering::SeqCst);
    // mutations hold the shared side of the account lock; an account import takes the exclusive side
    let _account = d.account.read().await;
    if b.generation.load(std::sync::atomic::Ordering::SeqCst) != gen0 {
        return Err(
            "the account changed while this command waited; nothing was done, try again".into(),
        );
    }
    // a plain name is never searched: the first hit may be a different person
    let p = crate::ops::profile_path_explicit(d, &b, spec).await?;
    let t = b.acquire().await?;
    same_account(&b, gen0)?;
    let text_of = |v: &Value| -> Res<String> {
        match v {
            Value::String(s) => Ok(s.clone()),
            other => Err(format!("unexpected friend button state: {other}")),
        }
    };
    let r = async {
        b.goto(&t, &format!("https://www.facebook.com{p}")).await?;
        let state = text_of(&b.eval(&t, "window.__fb.friendWait()").await?)?;
        match state.as_str() {
            "friends" => {
                out.line("already friends");
                return Ok(());
            }
            "requested" => {
                out.line("friend request already sent");
                return Ok(());
            }
            "can-add" => {}
            "ambiguous" => {
                return Err("several friend controls on this page; nothing was clicked".into());
            }
            _ => return Err("no Add friend button on this profile".into()),
        }
        same_account(&b, gen0)?;
        if out.cancelled() {
            return Err("cancelled by client; no request was sent".into());
        }
        let after = text_of(&b.eval(&t, "window.__fb.friendAdd()").await?)?;
        match after.as_str() {
            "requested" | "friends" => {
                out.line("friend request sent");
                Ok(())
            }
            other => Err(format!("friend request not confirmed (state: {other})")),
        }
    }
    .await;
    b.release(t).await;
    r
}

pub async fn comment(d: &Daemon, args: &[String], out: &Out) -> Res<()> {
    let a = parse(args, &["reply"], &[])?;
    let usage = "usage: comment <post> <text> [--reply <text of a comment>]";
    let spec = a.pos.first().ok_or(usage)?;
    let text = a.pos[1..].join(" ");
    if text.is_empty() {
        return Err(usage.into());
    }
    let reply = a.text("reply")?;
    let path = resolve_post_strict(d, spec).await?;
    let b = d.browser(out).await?;
    let gen0 = b.generation.load(std::sync::atomic::Ordering::SeqCst);
    // mutations hold the shared side of the account lock; an account import takes the exclusive side
    let _account = d.account.read().await;
    if b.generation.load(std::sync::atomic::Ordering::SeqCst) != gen0 {
        return Err(
            "the account changed while this command waited; nothing was done, try again".into(),
        );
    }
    let t = b.acquire().await?;
    same_account(&b, gen0)?;
    let r = async {
        let focus = match reply {
            Some(to) => format!("window.__fb.commentReply({})", json!(to)),
            None => "window.__fb.commentFocus()".into(),
        };
        ok(&prepared(&b, &t, &path, &focus).await?)?;
        type_into(&b, &t, &text).await?;
        ok(&b.eval(&t, "window.__fb.commentMark()").await?)?;
        same_account(&b, gen0)?;
        if out.cancelled() {
            return Err("cancelled by client; nothing was commented".into());
        }
        b.key(&t, "Enter", "Enter", 13, 0).await?;
        let deadline = Instant::now() + Duration::from_secs(15);
        // our own new comment, by content: someone else's comment arriving must not confirm ours
        while b.eval(&t, "window.__fb.commentSent()").await? != Value::Bool(true) {
            if Instant::now() > deadline {
                return Err("comment not confirmed; it may have been posted: check with `fb view` before retrying".into());
            }
            tokio::time::sleep(Duration::from_millis(150)).await;
        }
        out.line("commented");
        Ok(())
    }
    .await;
    b.release(t).await;
    r
}

/// Which picker entry a short label ("Remove Love") names: one word, then the reaction. A longer label
/// also names the author, whose name can end like a reaction.
fn current_reaction(label: &str, picker: &[String]) -> Option<usize> {
    let l = label.to_lowercase();
    let (_, reaction) = l.split_once(' ')?;
    picker.iter().position(|p| p == reaction)
}

/// The reaction selected on the post, as its place in the picker. Facebook's data store decides; without
/// it only a label that is exactly the neutral "Like", or a word and a reaction ("Remove Love"), is
/// understood: any other may be either, and pressing the button on a wrong guess would toggle it.
fn selected(info: &Value, picker: &[String]) -> Res<Option<usize>> {
    if let Some(current) = info["current"].as_i64() {
        return Ok(usize::try_from(current).ok());
    }
    let label = info["label"].as_str().unwrap_or("").to_lowercase();
    if picker.first().is_some_and(|like| *like == label) {
        return Ok(None);
    }
    current_reaction(&label, picker)
        .map(Some)
        .ok_or_else(|| format!("cannot tell your current reaction from '{label}'"))
}

/// Join a group. Idempotent: already joined / already requested is reported,
/// not re-clicked. A group that asks membership questions gets its questions
/// reported back; answering them is the user's call, nothing is submitted.
pub async fn group_join(d: &Daemon, args: &[String], out: &Out) -> Res<()> {
    let a = parse(args, &[], &[])?;
    let spec = a.pos.first().ok_or("usage: group-join <group>")?;
    let b: Arc<Browser> = d.browser(out).await?;
    let p = crate::ops::group_path(d, spec)?;
    let gen0 = b.generation.load(std::sync::atomic::Ordering::SeqCst);
    // mutations hold the shared side of the account lock; an account import takes the exclusive side
    let _account = d.account.read().await;
    if b.generation.load(std::sync::atomic::Ordering::SeqCst) != gen0 {
        return Err(
            "the account changed while this command waited; nothing was done, try again".into(),
        );
    }
    let t = b.acquire().await?;
    same_account(&b, gen0)?;
    let r = async {
        b.goto(&t, &format!("https://www.facebook.com{p}")).await?;
        let state = match b.eval(&t, "window.__fb.groupWait()").await? {
            Value::String(s) => s,
            other => return Err(format!("unexpected group button state: {other}")),
        };
        match state.as_str() {
            "joined" => {
                out.line("already joined");
                return Ok(());
            }
            "pending" => {
                out.line("join request already pending");
                return Ok(());
            }
            "can-join" => {}
            _ => return Err("no Join group button on this group page".into()),
        }
        same_account(&b, gen0)?;
        if out.cancelled() {
            return Err("cancelled by client; no join was attempted".into());
        }
        let after = match b.eval(&t, "window.__fb.groupJoin()").await? {
            Value::String(s) => s,
            other => return Err(format!("unexpected join result: {other}")),
        };
        if let Some(qs) = after.strip_prefix("questions:") {
            // TSV so callers can present the questions and answer them with
            // group-apply: a count line, then one `q<TAB>question` per line
            let list: Vec<String> = serde_json::from_str(qs).unwrap_or_default();
            out.line(format!("questions\t{}", list.len()));
            for q in &list {
                out.line(format!("q\t{}", q.replace(['\t', '\n'], " ")));
            }
            return Ok(());
        }
        match after.as_str() {
            "joined" => {
                out.line("joined group");
                Ok(())
            }
            "pending" => {
                out.line("join requested; an admin must approve");
                Ok(())
            }
            other => Err(format!("join not confirmed (state: {other})")),
        }
    }
    .await;
    b.release(t).await;
    r
}

/// Leave a group. Idempotent: not a member is reported, not an error.
/// A pending join request is left alone (cancelling is a different action).
pub async fn group_leave(d: &Daemon, args: &[String], out: &Out) -> Res<()> {
    let a = parse(args, &[], &[])?;
    let spec = a.pos.first().ok_or("usage: group-leave <group>")?;
    let b: Arc<Browser> = d.browser(out).await?;
    let p = crate::ops::group_path(d, spec)?;
    let gen0 = b.generation.load(std::sync::atomic::Ordering::SeqCst);
    // mutations hold the shared side of the account lock; an account import takes the exclusive side
    let _account = d.account.read().await;
    if b.generation.load(std::sync::atomic::Ordering::SeqCst) != gen0 {
        return Err(
            "the account changed while this command waited; nothing was done, try again".into(),
        );
    }
    let t = b.acquire().await?;
    same_account(&b, gen0)?;
    let r = async {
        b.goto(&t, &format!("https://www.facebook.com{p}")).await?;
        let state = match b.eval(&t, "window.__fb.groupWait()").await? {
            Value::String(s) => s,
            other => return Err(format!("unexpected group button state: {other}")),
        };
        match state.as_str() {
            "can-join" => {
                out.line("not a member of this group");
                return Ok(());
            }
            "pending" => {
                return Err(
                    "your join request is still pending; cancel it from the group page".into(),
                );
            }
            "joined" => {}
            _ => return Err("no membership button on this group page".into()),
        }
        same_account(&b, gen0)?;
        if out.cancelled() {
            return Err("cancelled by client; you are still a member".into());
        }
        let opened = match b.eval(&t, "window.__fb.groupLeaveOpen()").await? {
            Value::String(s) => s,
            other => return Err(format!("unexpected leave result: {other}")),
        };
        if opened != "ready" {
            return Err(format!("leave not confirmed (state: {opened})"));
        }
        same_account(&b, gen0)?;
        if out.cancelled() {
            return Err("cancelled by client; you are still a member".into());
        }
        let after = match b.eval(&t, "window.__fb.groupLeaveConfirm()").await? {
            Value::String(s) => s,
            other => return Err(format!("unexpected leave result: {other}")),
        };
        match after.as_str() {
            "left" => {
                out.line("left group");
                Ok(())
            }
            other => Err(format!("leave not confirmed (state: {other})")),
        }
    }
    .await;
    b.release(t).await;
    r
}

/// Join a group that asks membership questions, answering them in order:
/// `group-apply <group> <answer>...`. Choice questions take the answer that
/// matches an option label; text questions take the answer as typed.
pub async fn group_apply(d: &Daemon, args: &[String], out: &Out) -> Res<()> {
    let a = parse(args, &[], &[])?;
    let spec = a
        .pos
        .first()
        .ok_or("usage: group-apply <group> <answer>...")?;
    let answers: Vec<String> = a.pos.iter().skip(1).cloned().collect();
    if answers.is_empty() {
        return Err("usage: group-apply <group> <answer>...".into());
    }
    let b: Arc<Browser> = d.browser(out).await?;
    let p = crate::ops::group_path(d, spec)?;
    let gen0 = b.generation.load(std::sync::atomic::Ordering::SeqCst);
    // mutations hold the shared side of the account lock; an account import takes the exclusive side
    let _account = d.account.read().await;
    if b.generation.load(std::sync::atomic::Ordering::SeqCst) != gen0 {
        return Err(
            "the account changed while this command waited; nothing was done, try again".into(),
        );
    }
    let t = b.acquire().await?;
    same_account(&b, gen0)?;
    let r = async {
        b.goto(&t, &format!("https://www.facebook.com{p}")).await?;
        let state = match b.eval(&t, "window.__fb.groupWait()").await? {
            Value::String(s) => s,
            other => return Err(format!("unexpected group button state: {other}")),
        };
        match state.as_str() {
            "joined" => {
                out.line("already joined");
                return Ok(());
            }
            "pending" => {
                out.line("join request already pending");
                return Ok(());
            }
            "can-join" => {}
            _ => return Err("no Join group button on this group page".into()),
        }
        same_account(&b, gen0)?;
        if out.cancelled() {
            return Err("cancelled by client; no answers were submitted".into());
        }
        let filled = match b
            .eval(
                &t,
                &format!("window.__fb.groupApplyFill({})", json!(answers)),
            )
            .await?
        {
            Value::String(s) => s,
            other => return Err(format!("unexpected apply result: {other}")),
        };
        if let Some(want) = filled.strip_prefix("no-option:") {
            return Err(format!(
                "no option matches the answer '{want}'; nothing was submitted"
            ));
        }
        let after = if filled == "ready" {
            same_account(&b, gen0)?;
            if out.cancelled() {
                return Err("cancelled by client; no answers were submitted".into());
            }
            match b.eval(&t, "window.__fb.groupApplySubmit()").await? {
                Value::String(s) => s,
                other => return Err(format!("unexpected apply result: {other}")),
            }
        } else {
            filled
        };
        match after.as_str() {
            "joined" => {
                out.line("joined group");
                Ok(())
            }
            "pending" | "submitted" => {
                out.line("answers submitted; an admin must approve");
                Ok(())
            }
            "no-questions" => {
                Err("this group shows no membership questions; use group-join instead".into())
            }
            other => Err(format!("answers not confirmed submitted (state: {other})")),
        }
    }
    .await;
    b.release(t).await;
    r
}

async fn probe_picker(b: &Browser, t: &Tab, idx: usize, x: f64, y: f64, round: u32) -> Res<Value> {
    if round > 0 {
        // A picker left open by the previous attempt is still the
        // picker: reuse it instead of tagging it as scenery (tagging
        // it would leave the retry waiting for a second picker that
        // can never appear while the first is open).
        let open = b
            .eval(t, &format!("window.__fb.reactionPick({idx}, {x}, {y})"))
            .await?;
        if open["labels"].as_array().is_some_and(|l| !l.is_empty()) {
            return Ok(open);
        }
        b.hover(t, x + 40.0, y + 60.0).await?;
        tokio::time::sleep(Duration::from_millis(250)).await;
        // The picker (if any) has closed again; re-tag what remains.
        b.eval(t, "window.__fb.markToolbars()").await?;
    }
    b.hover(t, x, y).await?;
    // Both rounds get the full window: on a slow machine each probe eval
    // is itself slow, and a short second window missed a 1.6s picker on
    // the macOS CI runner while Linux and Windows passed.
    let deadline = std::time::Instant::now() + Duration::from_millis(5000);
    let mut before = Value::Null;
    loop {
        let pick = b
            .eval(t, &format!("window.__fb.reactionPick({idx}, {x}, {y})"))
            .await?;
        // the picker slides into place: a click is aimed only once it stands still
        let open = pick["labels"].as_array().is_some_and(|l| !l.is_empty());
        if open && pick == before || std::time::Instant::now() >= deadline {
            return Ok(pick);
        }
        before = pick;
        tokio::time::sleep(Duration::from_millis(if open { 120 } else { 250 })).await;
    }
}

pub async fn react(d: &Daemon, args: &[String], out: &Out) -> Res<()> {
    let a = parse(args, &["comment"], &[])?;
    let spec = a
        .pos
        .first()
        .ok_or("usage: react <post> [like|love|care|haha|wow|sad|angry|none] [--comment <text of a comment>]")?;
    if a.pos.len() > 2 {
        return Err("react takes a post and one reaction; quote the text for --comment".into());
    }
    let comment = a.text("comment")?;
    let target = if comment.is_some() { "comment" } else { "post" };
    let kind = a.pos.get(1).map(String::as_str).unwrap_or("like");
    let idx = [
        "like", "love", "care", "haha", "wow", "sad", "angry", "none",
    ]
    .iter()
    .position(|k| *k == kind)
    .ok_or("reaction must be like|love|care|haha|wow|sad|angry|none")?;
    let path = resolve_post_strict(d, spec).await?;
    let b: Arc<Browser> = d.browser(out).await?;
    let gen0 = b.generation.load(std::sync::atomic::Ordering::SeqCst);
    // mutations hold the shared side of the account lock; an account import takes the exclusive side
    let _account = d.account.read().await;
    if b.generation.load(std::sync::atomic::Ordering::SeqCst) != gen0 {
        return Err(
            "the account changed while this command waited; nothing was done, try again".into(),
        );
    }
    let t = b.acquire().await?;
    same_account(&b, gen0)?;
    let r = async {
        open_post(&b, &t, &path).await?;
        if let Some(comment) = comment {
            ok(&b
                .eval(
                    &t,
                    &format!("window.__fb.reactToComment({})", json!(comment)),
                )
                .await?)?;
        }
        let info = b.eval(&t, "window.__fb.likeInfo()").await?;
        let (x, y) = (
            info["x"].as_f64().ok_or("no like button")?,
            info["y"].as_f64().ok_or("no like button")?,
        );
        // The picker opens on hover after Facebook's own delay, which is not
        // fixed: hover and poll for it (one re-hover if it never comes)
        // instead of probing once after a fixed sleep. reactionPick anchors
        // on the button's coordinates, so a same-sized toolbar elsewhere
        // on the page cannot be mistaken for the picker.
        // Tag the toolbars already on the page: the picker is the one
        // that appears after the hover, whenever that is.
        b.eval(&t, "window.__fb.markToolbars()").await?;
        let mut pick = probe_picker(&b, &t, idx.min(6), x, y, 0).await?;
        if !pick["labels"].as_array().is_some_and(|l| !l.is_empty()) {
            pick = probe_picker(&b, &t, idx.min(6), x, y, 1).await?;
        }
        let labels: Vec<String> = match pick["labels"].as_array() {
            Some(a) if !a.is_empty() => a
                .iter()
                .map(|l| l.as_str().unwrap_or("").to_lowercase())
                .collect(),
            _ => return Err("reaction picker did not open (nothing was changed)".into()),
        };
        let current = selected(&info, &labels).map_err(|e| format!("{e} (nothing was changed)"))?;
        same_account(&b, gen0)?;
        if out.cancelled() {
            return Err("cancelled by client; reaction unchanged".into());
        }
        if idx == 7 {
            if current.is_some() {
                ok(&b.eval(&t, "window.__fb.likePress()").await?)?;
                let deadline = std::time::Instant::now() + Duration::from_millis(6000);
                let mut off = false;
                while std::time::Instant::now() < deadline {
                    tokio::time::sleep(Duration::from_millis(300)).await;
                    let now = b.eval(&t, "window.__fb.likeInfo()").await?;
                    if selected(&now, &labels) == Ok(None) {
                        off = true;
                        break;
                    }
                }
                if !off {
                    return Err(format!("the reaction did not come off the {target}"));
                }
            }
        } else if current != Some(idx) {
            // Click, then verify that the post now has the picked reaction;
            // one full retry, then report honestly instead of success.
            let mut landed = false;
            for attempt in 0..2 {
                if attempt > 0 {
                    pick = probe_picker(&b, &t, idx.min(6), x, y, 1).await?;
                    if !pick["labels"].as_array().is_some_and(|l| !l.is_empty()) {
                        break;
                    }
                }
                let (px, py) = (
                    pick["x"].as_f64().ok_or("reaction picker not found")?,
                    pick["y"].as_f64().ok_or("reaction picker not found")?,
                );
                // The verification wait and picker probing can take seconds;
                // a client that disconnected meanwhile must not get a fresh
                // click dispatched on its behalf.
                if out.cancelled() {
                    return Err("cancelled by client; reaction unchanged".into());
                }
                b.click(&t, px, py).await?;
                let deadline = std::time::Instant::now() + Duration::from_millis(6000);
                loop {
                    let now = b.eval(&t, "window.__fb.likeInfo()").await?;
                    if selected(&now, &labels) == Ok(Some(idx)) {
                        landed = true;
                        break;
                    }
                    if std::time::Instant::now() >= deadline {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(250)).await;
                }
                if landed {
                    break;
                }
            }
            if !landed {
                // Say what the page actually shows: a diagnosable error
                // beats a bare failure (this is how a macOS-only miss
                // was pinned down — label and picker state tell apart a
                // click that missed from a label that never changed).
                let now = b.eval(&t, "window.__fb.likeInfo()").await?;
                let l = now["label"].as_str().unwrap_or("");
                let still = b
                    .eval(
                        &t,
                        &format!("window.__fb.reactionPick({}, {x}, {y})", idx.min(6)),
                    )
                    .await?;
                let picker_open = still["labels"].as_array().is_some_and(|a| !a.is_empty());
                return Err(format!(
                    "the reaction did not land on the {target} (button reads '{l}', picker {})",
                    if picker_open { "still open" } else { "closed" }
                ));
            }
        }
        let _ = b
            .eval(&t, "document.activeElement&&document.activeElement.blur()")
            .await;
        tokio::time::sleep(Duration::from_millis(700)).await;
        out.line(format!("reacted {kind}"));
        Ok(())
    }
    .await;
    b.release(t).await;
    r
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn create_response_with_a_story_is_a_receipt() {
        let body = r#"for (;;);{"data":{"story_create":{"story":{"url":"https://www.facebook.com/a/posts/pfbid1","default_actor":{"id":"7"}}}}}
{"label":"later","path":["story_create"],"data":{"x":1}}"#;
        assert_eq!(
            parse_created(body, "7", "/7"),
            Ok(Some(Created::Story("/a/posts/pfbid1".into())))
        );
    }

    #[test]
    fn create_response_without_a_story_yet_is_pending() {
        use base64::Engine;
        let id = |s: &str| base64::engine::general_purpose::STANDARD.encode(s);
        let pending = |create: Value| {
            parse_created(
                &json!({"data":{"story_create":create}}).to_string(),
                "7",
                "/7",
            )
        };
        let want = |post: &str| Ok(Some(Created::Pending(Some(format!("/7/posts/{post}")))));
        assert_eq!(
            pending(json!({"story":null,"story_id":id("S:_I7:55:55"),"post_id":"55"})),
            want("55")
        );
        assert_eq!(
            pending(json!({"story":null,"story_id":id("S:_I7:55:55"),"post_id":55})),
            want("55")
        );
        // video stories put VK before the post id
        assert_eq!(
            pending(json!({"story":null,"story_id":id("S:_I7:VK:55")})),
            want("55")
        );
        assert_eq!(
            pending(json!({"story":null,"story_id":"opaque"})),
            Ok(Some(Created::Pending(None)))
        );
        // an opaque id verifies no actor, so a post_id beside it is no path either
        for post_id in [json!("55"), json!(55)] {
            assert_eq!(
                pending(json!({"story":null,"story_id":"opaque","post_id":post_id})),
                Ok(Some(Created::Pending(None)))
            );
        }
        // live format of 2026-12-22: another number of the same account, and no repeated post id
        assert_eq!(
            pending(json!({"story":null,"story_id":id("S:_I1483813998141601:55"),"post_id":"55"})),
            want("55")
        );
    }

    #[test]
    fn create_response_without_any_identity_stays_an_error() {
        for body in [
            r#"{"data":{"story_create":{"story":null}}}"#,
            r#"{"data":{}}"#,
        ] {
            assert_eq!(
                parse_created(body, "7", "/7"),
                Err("unique creation identity missing".to_string())
            );
        }
    }

    #[test]
    fn create_response_errors_tell_transient_from_final() {
        assert_eq!(
            parse_created(r#"{"errors":[{"is_transient":true}]}"#, "7", "/7"),
            Ok(None)
        );
        assert_eq!(
            parse_created(r#"{"errors":[{"message":"no"}]}"#, "7", "/7"),
            Err("Facebook rejected the creation request".to_string())
        );
    }

    #[test]
    fn video_files_keep_a_video_mime_type() {
        assert_eq!(mime_of("clip.MP4"), "video/mp4");
        assert_eq!(mime_of("clip.mov"), "video/quicktime");
        assert_eq!(mime_of("story.webm"), "video/webm");
        assert_eq!(mime_of("photo.jpg"), "image/jpeg");
    }

    #[test]
    fn a_short_label_names_the_selected_reaction() {
        let picker: Vec<String> = ["thích", "yêu thích", "thương thương", "haha"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        assert_eq!(current_reaction("Gỡ Yêu thích", &picker), Some(1));
        assert_eq!(current_reaction("Gỡ Thích", &picker), Some(0));
        assert_eq!(current_reaction("Gỡ Haha", &picker), Some(3));
        assert_eq!(current_reaction("Bày tỏ cảm xúc", &picker), None);
    }

    #[test]
    fn the_selected_reaction_comes_from_the_store_and_is_never_guessed() {
        let picker: Vec<String> = ["like", "love", "haha"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        let of = |v: Value| selected(&v, &picker);
        // live labels of 2026-12-22: neutral and selected both name the author
        let neutral = "React with Like to Love Haha's post";
        assert_eq!(of(json!({"label": neutral, "current": -1})), Ok(None));
        assert_eq!(of(json!({"label": neutral, "current": 1})), Ok(Some(1)));
        assert!(of(json!({"label": neutral})).is_err());
        assert_eq!(of(json!({"label": "Like"})), Ok(None));
        assert_eq!(of(json!({"label": "Remove Like"})), Ok(Some(0)));
        assert_eq!(of(json!({"label": "Remove Love"})), Ok(Some(1)));
        assert!(of(json!({"label": ""})).is_err());
        assert!(of(json!({"label": "React with Like to a post of Love"})).is_err());
    }
}
