//! A profile's / page's category tabs beyond Posts / About / Friends
//! (BlindFB #36): Photos (of you / by you), Albums and Reels as row
//! lists in the same [name, url, info] shape as the group photos.
//! Desktop Facebook has no profile Videos tab — /<who>/videos renders
//! an empty page (verified live 2026-11-30) and a profile's videos live
//! under Reels — so there is deliberately no profile-videos command.

use crate::browser::Browser;
use crate::cdp::Res;
use crate::daemon::{Daemon, Out};
use crate::ops::parse;
use serde_json::Value;
use std::sync::Arc;

/// The tab URL for a profile path: vanity paths take a /segment, the
/// profile.php?id= form takes the equivalent sk= parameter.
fn tab_url(path: &str, vanity: &str, sk: &str) -> String {
    if let Some(id) = path.strip_prefix("/profile.php?id=") {
        let id = id.split(['&', '?', '#']).next().unwrap_or(id);
        format!("https://www.facebook.com/profile.php?id={id}&sk={sk}")
    } else {
        // the resolved path can carry a query or fragment and a trailing
        // slash; the tab segment must land on the bare vanity path
        let path = path
            .split(['?', '#'])
            .next()
            .unwrap_or(path)
            .trim_end_matches('/');
        format!("https://www.facebook.com{path}/{vanity}")
    }
}

/// One TSV record: cells flattened the way the existing row output does
/// it (ops.rs `cell`), so a description with line breaks stays on its
/// own record's line instead of splitting the record.
fn tsv(cells: &[String]) -> String {
    cells
        .iter()
        .map(|c| c.replace(['\t', '\n'], " "))
        .collect::<Vec<_>>()
        .join("\t")
}
async fn category_rows(
    d: &Daemon,
    out: &Out,
    args: &[String],
    vanity: &str,
    sk: &str,
    js_fn: &str,
    empty_note: &str,
) -> Res<()> {
    let a = parse(args, &[], &[])?;
    let who = a.pos.first().map(String::as_str).unwrap_or("me");
    let b: Arc<Browser> = d.browser(out).await?;
    let p = crate::ops::profile_path(d, &b, who).await?;
    let n = a.n.unwrap_or(100);
    let t = b.acquire().await?;
    let r = async {
        b.goto(&t, &tab_url(&p, vanity, sk)).await?;
        let v = b
            .eval(&t, &format!("window.__fb.{js_fn}({n}).then(JSON.stringify)"))
            .await?;
        let v: Value = serde_json::from_str(v.as_str().unwrap_or("{}")).map_err(|e| e.to_string())?;
        if let Some(e) = v["err"].as_str() {
            return Err(e.to_string());
        }
        let mut printed = false;
        if let Some(rows) = v["rows"].as_array() {
            for row in rows {
                let f: Vec<String> = row
                    .as_array()
                    .map(|a| {
                        a.iter()
                            .map(|x| x.as_str().unwrap_or("").to_string())
                            .collect()
                    })
                    .unwrap_or_default();
                if f.len() >= 2 {
                    out.line(tsv(&f));
                    printed = true;
                }
            }
        }
        if !printed {
            out.err(v["note"].as_str().unwrap_or(empty_note));
        }
        Ok(())
    }
    .await;
    b.release(t).await;
    r
}

pub async fn profile_photos(d: &Daemon, args: &[String], out: &Out) -> Res<()> {
    // --by reads "Your photos" (photos_by); the default tab is "Photos of
    // you", which is what /<who>/photos itself shows.
    let by = args.iter().any(|x| x == "--by");
    let rest: Vec<String> = args.iter().filter(|x| *x != "--by").cloned().collect();
    let (vanity, sk) = if by {
        ("photos_by", "photos_by")
    } else {
        ("photos", "photos_of")
    };
    category_rows(d, out, &rest, vanity, sk, "profilePhotos", "no photos visible").await
}

pub async fn profile_albums(d: &Daemon, args: &[String], out: &Out) -> Res<()> {
    category_rows(d, out, args, "photos_albums", "photos_albums", "profileAlbums", "no albums visible").await
}

pub async fn profile_reels(d: &Daemon, args: &[String], out: &Out) -> Res<()> {
    // /<who>/reels_tab redirects to /<who>/reels/; goto follows it.
    category_rows(d, out, args, "reels_tab", "reels", "profileReels", "no reels visible").await
}

#[cfg(test)]
mod tests {
    use super::{tab_url, tsv};

    #[test]
    fn tab_url_forms() {
        assert_eq!(
            tab_url("/serrebi", "photos", "photos_of"),
            "https://www.facebook.com/serrebi/photos"
        );
        assert_eq!(
            tab_url("/profile.php?id=123", "photos", "photos_of"),
            "https://www.facebook.com/profile.php?id=123&sk=photos_of"
        );
        assert_eq!(
            tab_url("/profile.php?id=123&ref=x", "reels_tab", "reels"),
            "https://www.facebook.com/profile.php?id=123&sk=reels"
        );
        assert_eq!(
            tab_url("/serrebi?ref=x#top", "photos", "photos_of"),
            "https://www.facebook.com/serrebi/photos"
        );
        assert_eq!(
            tab_url("/serrebi/", "photos", "photos_of"),
            "https://www.facebook.com/serrebi/photos"
        );
    }

    #[test]
    fn tsv_flattens_breaks_and_tabs() {
        let cells = vec![
            "Line one\nLine two".to_string(),
            "https://www.facebook.com/x".to_string(),
            "a\tb".to_string(),
        ];
        assert_eq!(
            tsv(&cells),
            "Line one Line two\thttps://www.facebook.com/x\ta b"
        );
    }
}
