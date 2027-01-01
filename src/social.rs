//! Everyday actions on people and posts, and the lists that go with them. The page scripts are in
//! js/social.js: `prepare…` finds the control and says whether there is anything to do, `commit`
//! presses it and confirms the result.
use crate::act::{ok, on_page, prepared, same_account, type_into};
use crate::cdp::Res;
use crate::daemon::{Daemon, Out};
use crate::ops::{parse, profile_path_explicit, resolve_post_strict, run_js};
use serde_json::{Value, json};

pub async fn requests(d: &Daemon, args: &[String], out: &Out) -> Res<()> {
    list(d, args, out, "friends/requests", "requests", 20).await
}

pub async fn birthdays(d: &Daemon, args: &[String], out: &Out) -> Res<()> {
    list(d, args, out, "events/birthdays", "birthdays", 100).await
}

pub async fn saved(d: &Daemon, args: &[String], out: &Out) -> Res<()> {
    list(d, args, out, "saved", "saved", 10).await
}

async fn list(d: &Daemon, args: &[String], out: &Out, page: &str, call: &str, n: usize) -> Res<()> {
    let a = parse(args, &[], &[])?;
    let b = d.browser(out).await?;
    let url = format!("https://www.facebook.com/{page}");
    run_js(d, &b, out, &url, call, a.n.unwrap_or(n)).await
}

/// `friend-accept`, `friend-decline`, `unfriend`, `follow` and `unfollow`.
pub async fn person(d: &Daemon, args: &[String], out: &Out, command: &str) -> Res<()> {
    let a = parse(args, &[], &["dry"])?;
    let usage = || format!("usage: {command} <ref|url|@handle|id> [--dry]");
    let [who] = a.pos.as_slice() else {
        return Err(usage());
    };
    let kind = command.trim_start_matches("friend-");
    let (done, already) = match kind {
        "accept" => ("friend request accepted", "already friends"),
        "decline" => ("friend request declined", ""),
        "unfriend" => ("unfriended", "not friends"),
        "follow" => ("following", "already following"),
        _ => ("unfollowed", "not following"),
    };
    on_page(d, out, async |b, t, gen0| {
        // a plain name is never searched: the first hit may be a different person
        let path = profile_path_explicit(d, b, who).await?;
        let js = format!("window.__fb.preparePerson({})", json!(kind));
        let ready = prepared(b, t, &path, &js).await?;
        finish(b, t, gen0, out, &ready, a.flag("dry"), done, already).await
    })
    .await
}

/// `save` and `unsave`.
pub async fn save(d: &Daemon, args: &[String], out: &Out, on: bool) -> Res<()> {
    let a = parse(args, &[], &["dry"])?;
    let [post] = a.pos.as_slice() else {
        return Err("usage: save|unsave <post> [--dry]".into());
    };
    let path = resolve_post_strict(d, post).await?;
    let (done, already) = if on {
        ("saved", "already saved")
    } else {
        ("unsaved", "not saved")
    };
    on_page(d, out, async |b, t, gen0| {
        let ready = prepared(b, t, &path, &format!("window.__fb.prepareSave({on})")).await?;
        finish(b, t, gen0, out, &ready, a.flag("dry"), done, already).await
    })
    .await
}

#[allow(clippy::too_many_arguments)]
async fn finish(
    b: &crate::browser::Browser,
    t: &crate::browser::Tab,
    gen0: u64,
    out: &Out,
    ready: &Value,
    dry: bool,
    done: &str,
    already: &str,
) -> Res<()> {
    match ready.as_str() {
        Some("already") => out.line(already),
        Some("ready") if dry => out.line("dry: possible, nothing was changed"),
        Some("ready") => {
            same_account(b, gen0)?;
            if out.cancelled() {
                return Err("cancelled by client; nothing was changed".into());
            }
            ok(&b.eval(t, "window.__fb.commit()").await?)?;
            out.line(done);
        }
        Some(why) => return Err(why.into()),
        None => return Err("the page gave no answer".into()),
    }
    Ok(())
}

pub async fn edit(d: &Daemon, args: &[String], out: &Out) -> Res<()> {
    let a = parse(args, &[], &[])?;
    let usage = "usage: edit <post> <new text>";
    let path = resolve_post_strict(d, a.pos.first().ok_or(usage)?).await?;
    let text = a.pos[1..].join(" ");
    if text.trim().is_empty() {
        return Err(usage.into());
    }
    on_page(d, out, async |b, t, gen0| {
        ok(&prepared(b, t, &path, "window.__fb.editOpen()").await?)?;
        let command = if crate::browser::on_mac() { 4 } else { 2 };
        b.key(t, "a", "KeyA", 65, command).await?;
        type_into(b, t, &text).await?;
        same_account(b, gen0)?;
        if out.cancelled() {
            return Err("cancelled by client; the post is unchanged".into());
        }
        ok(&b
            .eval(t, &format!("window.__fb.editSave({})", json!(text)))
            .await?)?;
        if !crate::act::read_back(b, t, &path, &text, 15000).await? {
            return Err("saved, but the post does not show the new text yet".into());
        }
        out.line("edited");
        Ok(())
    })
    .await
}
