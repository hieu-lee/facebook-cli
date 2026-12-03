use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::process::Stdio;
use tokio::net::TcpListener;
use tokio::process::Command;
use tokio_tungstenite::tungstenite::Message;

async fn browser_fixture() -> (String, tokio::task::JoinHandle<Vec<String>>) {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let browser = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
        let mut methods = Vec::new();
        while let Some(Ok(Message::Text(request))) = ws.next().await {
            let request: Value = serde_json::from_str(&request).unwrap();
            let method = request["method"].as_str().unwrap();
            methods.push(method.to_owned());
            let result = match method {
                "Browser.getVersion" => json!({"userAgent": "HeadlessChrome"}),
                "Storage.getCookies" => json!({"cookies": []}),
                "Target.getBrowserContexts" | "Browser.close" => json!({}),
                method => panic!("unexpected browser request: {method}"),
            };
            let reply = json!({"id": request["id"], "result": result});
            ws.send(Message::text(reply.to_string())).await.unwrap();
            if method == "Browser.close" {
                break;
            }
        }
        methods
    });
    (format!("ws://127.0.0.1:{port}/"), browser)
}

#[tokio::test]
async fn client_can_manage_browser_selection_on_a_shared_daemon() {
    let fixture = std::env::temp_dir().join(format!("fb-no-import-{}", std::process::id()));
    let state = fixture.join("state");
    std::fs::create_dir_all(&state).unwrap();
    let cache = state.join("chats.tsv");
    std::fs::write(&cache, "fixture cache").unwrap();

    let (endpoint, browser) = browser_fixture().await;

    let fb = || {
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_fb"));
        cmd.env("FB_STATE", &state)
            .env("FB_CDP", &endpoint)
            .env("HOME", &fixture)
            .env("LOCALAPPDATA", &fixture)
            .env("CHROME_CONFIG_HOME", &fixture)
            .env("FB_TIMEOUT", "5")
            .env_remove("CHROME_USER_DATA_DIR")
            .env_remove("FB_SOCK")
            .env_remove("FB_NO_AUTO_IMPORT")
            .stdin(Stdio::null());
        cmd
    };

    // Start an ordinary daemon before sending the app's request. The setting
    // belongs to the client request, even if it connects to an existing daemon.
    let status = fb().arg("status").output().await.unwrap();
    let app = fb()
        .env("FB_NO_AUTO_IMPORT", "1")
        .arg("chats")
        .output()
        .await
        .unwrap();
    let app_preserved_cache = cache.is_file();
    let ordinary = fb().arg("chats").output().await.unwrap();
    let ordinary_preserved_cache = cache.is_file();
    let (source_endpoint, source) = browser_fixture().await;
    let login = fb()
        .env("FB_NO_AUTO_IMPORT", "1")
        .args(["login", "--from", &source_endpoint, "--close-source"])
        .output()
        .await
        .unwrap();
    let source_methods = tokio::time::timeout(std::time::Duration::from_secs(5), source).await;
    let stop = fb().arg("stop").output().await.unwrap();
    browser.abort();
    std::fs::remove_dir_all(fixture).unwrap();

    assert!(status.status.success(), "{status:?}");
    assert!(stop.status.success(), "{stop:?}");
    for result in [app, ordinary] {
        assert!(!result.status.success());
        assert!(
            String::from_utf8_lossy(&result.stderr).contains("not logged in to Facebook"),
            "{result:?}"
        );
    }
    assert!(app_preserved_cache, "the app entered the auto-import path");
    assert!(
        !ordinary_preserved_cache,
        "ordinary CLI requests still try auto-import"
    );
    assert!(
        String::from_utf8_lossy(&login.stderr).contains("your Chrome is not logged in to Facebook"),
        "{login:?}"
    );
    assert_eq!(
        source_methods.unwrap().unwrap(),
        [
            "Target.getBrowserContexts",
            "Storage.getCookies",
            "Browser.close"
        ]
    );
}
