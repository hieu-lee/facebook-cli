//! The pokes page (BlindFB #39): `pokes` lists who poked you (with a
//! poke-back affordance each) plus Facebook's suggested pokes, and
//! `poke` pokes one person back from that page.
use crate::browser::Browser;
use crate::cdp::Res;
use crate::daemon::{Daemon, Out};
use crate::ops::parse;
use serde_json::Value;
use std::sync::Arc;

pub async fn pokes(d: &Daemon, args: &[String], out: &Out) -> Res<()> {
    let a = parse(args, &[], &[])?;
    let n = a.n.unwrap_or(100);
    let b: Arc<Browser> = d.browser(out).await?;
    let t = b.acquire().await?;
    let r = async {
        b.goto(&t, "https://www.facebook.com/pokes").await?;
        let v = b
            .eval(&t, &format!("window.__fb.pokes({n}).then(JSON.stringify)"))
            .await?;
        let v: Value =
            serde_json::from_str(v.as_str().unwrap_or("{}")).map_err(|e| e.to_string())?;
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
                if f.len() >= 3 {
                    out.line(tsv(&f));
                    printed = true;
                }
            }
        }
        if !printed {
            out.err(v["note"].as_str().unwrap_or("no pokes"));
        }
        Ok(())
    }
    .await;
    b.release(t).await;
    r
}

pub async fn poke(d: &Daemon, args: &[String], out: &Out) -> Res<()> {
    let a = parse(args, &[], &["dry"])?;
    let spec = a
        .pos
        .first()
        .ok_or("usage: poke <who> [--dry]")?
        .clone();
    let b: Arc<Browser> = d.browser(out).await?;
    let gen0 = b.generation.load(std::sync::atomic::Ordering::SeqCst);
    // mutations hold the shared side of the account lock, like follow
    let _account = d.account.read().await;
    if b.generation.load(std::sync::atomic::Ordering::SeqCst) != gen0 {
        return Err(
            "the account changed while this command waited; nothing was done, try again".into(),
        );
    }
    let t = b.acquire().await?;
    let r = async {
        b.goto(&t, "https://www.facebook.com/pokes").await?;
        let who = serde_json::to_string(&spec).unwrap_or_else(|_| "\"\"".into());
        if a.flag("dry") {
            let v = b
                .eval(&t, &format!("window.__fb.pokePeek({who}).then(JSON.stringify)"))
                .await?;
            let v: Value = serde_json::from_str(v.as_str().unwrap_or("{}"))
                .map_err(|e| e.to_string())?;
            if let Some(e) = v["err"].as_str() {
                return Err(e.to_string());
            }
            let name = v["name"].as_str().unwrap_or("");
            out.line(format!("dry: would poke\t{name}"));
            return Ok(());
        }
        let v = b
            .eval(&t, &format!("window.__fb.poke({who}).then(JSON.stringify)"))
            .await?;
        let v: Value =
            serde_json::from_str(v.as_str().unwrap_or("{}")).map_err(|e| e.to_string())?;
        if let Some(e) = v["err"].as_str() {
            return Err(e.to_string());
        }
        let name = v["poked"].as_str().unwrap_or("");
        if name.is_empty() {
            return Err("the poke did not register".into());
        }
        out.line(format!("poked\t{name}"));
        Ok(())
    }
    .await;
    b.release(t).await;
    r
}

/// One printed row per record: tabs and newlines inside a field would
/// split it, so flatten them (the members idiom).
fn tsv(fields: &[String]) -> String {
    fields
        .iter()
        .map(|f| f.replace(['\t', '\n'], " "))
        .collect::<Vec<_>>()
        .join("\t")
}

#[cfg(test)]
mod tests {
    use super::tsv;

    #[test]
    fn tsv_flattens_delimiters() {
        let f = vec!["a\tb".to_string(), "c\nd".to_string()];
        assert_eq!(tsv(&f), "a b\tc d");
    }
}
