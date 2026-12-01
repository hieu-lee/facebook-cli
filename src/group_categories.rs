//! A group's category tabs beyond Discussion / Members / Photos
//! (BlindFB #36): the Videos and Files and Events tabs are row lists in
//! the same [name, url, info] shape as the group photos, and About is the
//! same shape with the section text as the info — so the app renders all
//! of them with its group-photos machinery. Featured needs no command
//! here: the announcements page is a normal post feed, so the existing
//! `posts` command reads it when handed the /announcements/ path.

use crate::browser::Browser;
use crate::cdp::Res;
use crate::daemon::{Daemon, Out};
use crate::ops::parse;
use serde_json::Value;
use std::sync::Arc;

/// One TSV record: cells flattened the way the existing row output does
/// it (ops.rs `cell`), so a caption or About text with line breaks stays
/// on its own record's line instead of splitting the record.
pub(crate) fn tsv(cells: &[String]) -> String {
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
    sub: &str,
    js_fn: &str,
    with_count: bool,
    empty_note: &str,
) -> Res<()> {
    let a = parse(args, &[], &[])?;
    let g = a
        .pos
        .first()
        .ok_or("usage: fb group-<category> <group> [-n 100]")?;
    let b: Arc<Browser> = d.browser(out).await?;
    let gp = crate::ops::group_path(d, g)?;
    let t = b.acquire().await?;
    let r = async {
        b.goto(
            &t,
            &format!("https://www.facebook.com{gp}{sub}"),
        )
        .await?;
        let v = if with_count {
            let n = a.n.unwrap_or(100);
            b.eval(
                &t,
                &format!("window.__fb.{js_fn}({n}).then(JSON.stringify)"),
            )
            .await?
        } else {
            b.eval(&t, &format!("window.__fb.{js_fn}().then(JSON.stringify)"))
                .await?
        };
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
            out.err(
                v["note"]
                    .as_str()
                    .unwrap_or(empty_note),
            );
        }
        Ok(())
    }
    .await;
    b.release(t).await;
    r
}

pub async fn group_videos(d: &Daemon, args: &[String], out: &Out) -> Res<()> {
    category_rows(d, out, args, "/media/videos/", "groupVideos", true, "no videos visible").await
}

pub async fn group_files(d: &Daemon, args: &[String], out: &Out) -> Res<()> {
    category_rows(d, out, args, "/files/files/", "groupFiles", true, "no files visible").await
}

pub async fn group_events(d: &Daemon, args: &[String], out: &Out) -> Res<()> {
    category_rows(d, out, args, "/events/", "groupEvents", true, "no events visible").await
}

pub async fn group_about(d: &Daemon, args: &[String], out: &Out) -> Res<()> {
    category_rows(d, out, args, "/about/", "groupAbout", false, "no about text visible").await
}

#[cfg(test)]
mod tests {
    use super::tsv;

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
