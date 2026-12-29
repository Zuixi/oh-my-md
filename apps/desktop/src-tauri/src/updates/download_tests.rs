use std::io::{Read, Write};
use std::net::TcpListener;
use std::thread;
use std::time::Duration;

use reqwest::Client;

use super::super::cache::{run_with_network_retries, CancelToken, NETWORK_RETRY_MAX_ATTEMPTS};
use super::super::transport::update_redirect_policy;
use super::*;

const TEST_MAX_BYTES: u64 = 1024;

fn test_client() -> Client {
    super::super::ensure_crypto_provider();
    Client::builder()
        .no_proxy()
        .redirect(update_redirect_policy())
        .build()
        .unwrap()
}

/// Starts a one-request HTTP server and returns its URL plus the request text.
fn serve(response: Vec<u8>) -> (String, thread::JoinHandle<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let handle = thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        let mut request = Vec::new();
        let mut byte = [0];
        while !request.ends_with(b"\r\n\r\n") {
            socket.read_exact(&mut byte).unwrap();
            request.push(byte[0]);
        }
        socket.write_all(&response).unwrap();
        String::from_utf8(request).unwrap()
    });
    (format!("http://{address}/update"), handle)
}

/// Starts a multi-request HTTP server on one address for retry flows.
fn serve_sequence(responses: Vec<Vec<u8>>) -> (String, thread::JoinHandle<Vec<String>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let handle = thread::spawn(move || {
        let mut requests = Vec::with_capacity(responses.len());
        for response in responses {
            let (mut socket, _) = listener.accept().unwrap();
            let mut request = Vec::new();
            let mut byte = [0];
            while !request.ends_with(b"\r\n\r\n") {
                socket.read_exact(&mut byte).unwrap();
                request.push(byte[0]);
            }
            socket.write_all(&response).unwrap();
            requests.push(String::from_utf8(request).unwrap());
        }
        requests
    });
    (format!("http://{address}/update"), handle)
}

fn http(status: &str, headers: &[(&str, &str)], body: &[u8]) -> Vec<u8> {
    let mut response = format!("HTTP/1.1 {status}\r\nConnection: close\r\n");
    for (name, value) in headers {
        response.push_str(&format!("{name}: {value}\r\n"));
    }
    response.push_str("\r\n");
    response
        .into_bytes()
        .into_iter()
        .chain(body.iter().copied())
        .collect()
}

#[tokio::test]
async fn a_broken_download_resumes_with_range() {
    let client = test_client();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("update.part");
    let (url, first) = serve(http("200 OK", &[("Content-Length", "10")], b"abcd"));
    let first_err = fetch(&client, &url, &path, TEST_MAX_BYTES, |_, _, _| {})
        .await
        .unwrap_err();
    assert!(first_err.is_retryable(), "{first_err}");
    first.join().unwrap();
    assert_eq!(tokio::fs::read(&path).await.unwrap(), b"abcd");

    let (url, second) = serve(http(
        "206 Partial Content",
        &[("Content-Range", "bytes 4-9/10"), ("Content-Length", "6")],
        b"efghij",
    ));
    let mut events = Vec::new();
    let outcome = fetch(
        &client,
        &url,
        &path,
        TEST_MAX_BYTES,
        |done, total, resumed| {
            events.push((done, total, resumed));
        },
    )
    .await
    .unwrap();
    let request = second.join().unwrap().to_ascii_lowercase();
    assert!(request.contains("range: bytes=4-"), "{request}");
    assert!(request.contains("accept-encoding: identity"), "{request}");
    assert_eq!(
        outcome,
        Outcome {
            resumed: true,
            total: Some(10),
            downloaded: 10,
        }
    );
    assert!(events.iter().all(|(_, _, resumed)| *resumed));
    assert_eq!(tokio::fs::read(&path).await.unwrap(), b"abcdefghij");
}

#[tokio::test]
async fn a_full_response_after_a_partial_replaces_the_file() {
    let client = test_client();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("update.part");
    tokio::fs::write(&path, b"stale").await.unwrap();
    let (url, request) = serve(http("200 OK", &[("Content-Length", "7")], b"fresh!!"));
    let outcome = fetch(&client, &url, &path, TEST_MAX_BYTES, |_, _, _| {})
        .await
        .unwrap();
    assert!(request
        .join()
        .unwrap()
        .to_ascii_lowercase()
        .contains("range: bytes=5-"));
    assert_eq!(
        outcome,
        Outcome {
            resumed: false,
            total: Some(7),
            downloaded: 7,
        }
    );
    assert_eq!(tokio::fs::read(&path).await.unwrap(), b"fresh!!");
    assert!(!beside(&path, "full").exists());
    assert!(!beside(&path, "backup").exists());
}

#[tokio::test]
async fn a_broken_full_fallback_preserves_the_previous_partial() {
    let client = test_client();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("update.part");
    tokio::fs::write(&path, b"stale").await.unwrap();
    let (url, _) = serve(http("200 OK", &[("Content-Length", "10")], b"fresh"));
    assert!(fetch(&client, &url, &path, TEST_MAX_BYTES, |_, _, _| {})
        .await
        .is_err());
    assert_eq!(tokio::fs::read(&path).await.unwrap(), b"stale");
    assert!(!beside(&path, "full").exists());
}

#[tokio::test]
async fn an_already_complete_partial_file_is_returned_on_416() {
    let client = test_client();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("update.part");
    tokio::fs::write(&path, b"done").await.unwrap();
    let (url, _) = serve(http(
        "416 Range Not Satisfiable",
        &[("Content-Range", "bytes */4")],
        b"",
    ));
    assert_eq!(
        fetch(&client, &url, &path, TEST_MAX_BYTES, |_, _, _| {})
            .await
            .unwrap(),
        Outcome {
            resumed: true,
            total: Some(4),
            downloaded: 4,
        }
    );
}

#[tokio::test]
async fn a_mismatched_416_resets_and_retries_from_zero() {
    let client = test_client();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("update.part");
    tokio::fs::write(&path, b"way-too-long").await.unwrap();
    let (url, handle) = serve_sequence(vec![
        http(
            "416 Range Not Satisfiable",
            &[("Content-Range", "bytes */5")],
            b"",
        ),
        http("200 OK", &[("Content-Length", "5")], b"fresh"),
    ]);
    let outcome = fetch(&client, &url, &path, TEST_MAX_BYTES, |_, _, _| {})
        .await
        .unwrap();
    let requests = handle.join().unwrap();
    assert!(requests[0]
        .to_ascii_lowercase()
        .contains("range: bytes=12-"));
    assert!(!requests[1].to_ascii_lowercase().contains("range:"));
    assert_eq!(
        outcome,
        Outcome {
            resumed: false,
            total: Some(5),
            downloaded: 5,
        }
    );
    assert_eq!(tokio::fs::read(&path).await.unwrap(), b"fresh");
}

#[tokio::test]
async fn a_close_delimited_response_reports_an_unknown_total() {
    let client = test_client();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("update.part");
    let (url, _) = serve(http("200 OK", &[], b"body"));
    assert_eq!(
        fetch(&client, &url, &path, TEST_MAX_BYTES, |_, _, _| {})
            .await
            .unwrap(),
        Outcome {
            resumed: false,
            total: None,
            downloaded: 4,
        }
    );
    assert_eq!(tokio::fs::read(&path).await.unwrap(), b"body");
}

#[tokio::test]
async fn a_backup_checkpoint_is_restored_before_resuming() {
    let client = test_client();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("update.part");
    tokio::fs::write(beside(&path, "backup"), b"old")
        .await
        .unwrap();
    let (url, request) = serve(http(
        "416 Range Not Satisfiable",
        &[("Content-Range", "bytes */3")],
        b"",
    ));
    let outcome = fetch(&client, &url, &path, TEST_MAX_BYTES, |_, _, _| {})
        .await
        .unwrap();
    assert!(request
        .join()
        .unwrap()
        .to_ascii_lowercase()
        .contains("range: bytes=3-"));
    assert_eq!(
        outcome,
        Outcome {
            resumed: true,
            total: Some(3),
            downloaded: 3,
        }
    );
    assert_eq!(tokio::fs::read(&path).await.unwrap(), b"old");
    assert!(!beside(&path, "backup").exists());
}

#[tokio::test]
async fn a_truncated_partial_body_is_rejected_and_preserves_flushed_bytes() {
    let client = test_client();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("update.part");
    tokio::fs::write(&path, b"abcd").await.unwrap();
    let (url, _) = serve(http(
        "206 Partial Content",
        &[("Content-Range", "bytes 4-9/10"), ("Content-Length", "6")],
        b"ef",
    ));
    let err = fetch(&client, &url, &path, TEST_MAX_BYTES, |_, _, _| {})
        .await
        .unwrap_err();
    assert!(err.is_retryable(), "{err}");
    let message = err.into_message();
    assert!(
        message.contains("6 of 10") || message.contains("stream"),
        "{message}"
    );
    assert_eq!(tokio::fs::read(&path).await.unwrap(), b"abcdef");
}

#[tokio::test]
async fn a_mismatched_206_start_preserves_partial_file() {
    let client = test_client();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("update.part");
    tokio::fs::write(&path, b"abcd").await.unwrap();
    let (url, _) = serve(http(
        "206 Partial Content",
        &[("Content-Range", "bytes 2-9/10"), ("Content-Length", "8")],
        b"cdefghij",
    ));
    let err = fetch(&client, &url, &path, TEST_MAX_BYTES, |_, _, _| {})
        .await
        .unwrap_err();
    assert!(!err.is_retryable(), "{err}");
    let message = err.into_message();
    assert!(
        message.contains("byte 2 while 4 was requested"),
        "{message}"
    );
    assert_eq!(tokio::fs::read(&path).await.unwrap(), b"abcd");
}

#[tokio::test]
async fn size_cap_resets_oversized_checkpoint_and_rejects_oversized_headers() {
    let client = test_client();
    let dir = tempfile::tempdir().unwrap();

    // Existing `.part` larger than cap is deleted and restarted cleanly from byte 0.
    let oversized_part = dir.path().join("oversized.part");
    tokio::fs::write(&oversized_part, b"0123456789abcdefX")
        .await
        .unwrap();
    let (url, handle) = serve(http("200 OK", &[("Content-Length", "8")], b"freshpkg"));
    let outcome = fetch(&client, &url, &oversized_part, 16, |_, _, _| {})
        .await
        .unwrap();
    let request = handle.join().unwrap();
    assert!(!request.to_ascii_lowercase().contains("range:"));
    assert_eq!(
        outcome,
        Outcome {
            resumed: false,
            total: Some(8),
            downloaded: 8,
        }
    );
    assert_eq!(tokio::fs::read(&oversized_part).await.unwrap(), b"freshpkg");

    // 200 OK with Content-Length above cap is rejected as Fatal without writing.
    let path_200 = dir.path().join("cap200.part");
    let (url, handle) = serve(http("200 OK", &[("Content-Length", "32")], b"0123456789"));
    let err = fetch(&client, &url, &path_200, 16, |_, _, _| {})
        .await
        .unwrap_err();
    handle.join().unwrap();
    assert!(!err.is_retryable(), "{err}");
    assert!(
        err.to_string().contains("exceeds maximum allowed size"),
        "{err}"
    );
    assert!(!path_200.exists());

    // 206 Partial Content with Content-Range total above cap is rejected as Fatal.
    let path_206 = dir.path().join("cap206.part");
    tokio::fs::write(&path_206, b"abcd").await.unwrap();
    let (url, handle) = serve(http(
        "206 Partial Content",
        &[("Content-Range", "bytes 4-19/20"), ("Content-Length", "16")],
        b"0123456789abcdef",
    ));
    let err = fetch(&client, &url, &path_206, 16, |_, _, _| {})
        .await
        .unwrap_err();
    handle.join().unwrap();
    assert!(!err.is_retryable(), "{err}");
    assert!(
        err.to_string().contains("exceeds maximum allowed size"),
        "{err}"
    );
    assert_eq!(tokio::fs::read(&path_206).await.unwrap(), b"abcd");
}

#[tokio::test]
async fn size_cap_stops_streaming_body_before_writing_past_cap() {
    let client = test_client();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("stream-cap.part");
    let (url, handle) = serve(http("200 OK", &[], b"0123456789abcdefEXTRA"));
    let err = fetch(&client, &url, &path, 16, |_, _, _| {})
        .await
        .unwrap_err();
    handle.join().unwrap();
    assert!(!err.is_retryable(), "{err}");
    assert!(
        err.to_string().contains("exceeds maximum allowed size"),
        "{err}"
    );
    let written = tokio::fs::read(&path).await.unwrap_or_default();
    assert!(
        written.len() <= 16,
        "must never write past cap, got {} bytes",
        written.len()
    );
}

#[tokio::test]
async fn redirect_policy_allows_local_loopback_http_redirect() {
    let client = test_client();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("redirect.part");
    let (target_url, target_handle) = serve(http("200 OK", &[("Content-Length", "4")], b"ok!!"));
    let (start_url, start_handle) = serve(http(
        "302 Found",
        &[("Location", target_url.as_str()), ("Content-Length", "0")],
        b"",
    ));
    let outcome = fetch(&client, &start_url, &path, TEST_MAX_BYTES, |_, _, _| {})
        .await
        .unwrap();
    start_handle.join().unwrap();
    target_handle.join().unwrap();
    assert_eq!(outcome.downloaded, 4);
    assert_eq!(tokio::fs::read(&path).await.unwrap(), b"ok!!");
}

#[tokio::test]
async fn network_retries_resume_transient_errors_and_stop_on_fatal_4xx() {
    let client = test_client();
    let dir = tempfile::tempdir().unwrap();

    // Truncated 200 -> retryable -> automatic resume via 206 succeeds.
    let resume_path = dir.path().join("retry-resume.part");
    let (url, handle) = serve_sequence(vec![
        http("200 OK", &[("Content-Length", "10")], b"abcd"),
        http(
            "206 Partial Content",
            &[("Content-Range", "bytes 4-9/10"), ("Content-Length", "6")],
            b"efghij",
        ),
    ]);
    let token = CancelToken::new();
    let outcome = run_with_network_retries(
        &token,
        NETWORK_RETRY_MAX_ATTEMPTS,
        Duration::from_millis(0),
        |_| fetch(&client, &url, &resume_path, TEST_MAX_BYTES, |_, _, _| {}),
    )
    .await
    .unwrap();
    let requests = handle.join().unwrap();
    assert_eq!(requests.len(), 2);
    assert!(requests[1].to_ascii_lowercase().contains("range: bytes=4-"));
    assert_eq!(outcome.downloaded, 10);
    assert_eq!(tokio::fs::read(&resume_path).await.unwrap(), b"abcdefghij");

    // HTTP 404 is Fatal: must NOT retry.
    let fatal_path = dir.path().join("fatal.part");
    let (url, handle) =
        serve_sequence(vec![http("404 Not Found", &[("Content-Length", "0")], b"")]);
    let err = run_with_network_retries(
        &token,
        NETWORK_RETRY_MAX_ATTEMPTS,
        Duration::from_millis(0),
        |_| fetch(&client, &url, &fatal_path, TEST_MAX_BYTES, |_, _, _| {}),
    )
    .await
    .unwrap_err();
    let requests = handle.join().unwrap();
    assert_eq!(requests.len(), 1);
    assert!(err.contains("404"), "{err}");

    // Persistent 503 retries exactly NETWORK_RETRY_MAX_ATTEMPTS times (1 + 2 = 3).
    let retry_path = dir.path().join("exhaust.part");
    let (url, handle) = serve_sequence(vec![
        http("503 Service Unavailable", &[("Content-Length", "0")], b""),
        http("503 Service Unavailable", &[("Content-Length", "0")], b""),
        http("503 Service Unavailable", &[("Content-Length", "0")], b""),
    ]);
    let err = run_with_network_retries(
        &token,
        NETWORK_RETRY_MAX_ATTEMPTS,
        Duration::from_millis(0),
        |_| fetch(&client, &url, &retry_path, TEST_MAX_BYTES, |_, _, _| {}),
    )
    .await
    .unwrap_err();
    let requests = handle.join().unwrap();
    assert_eq!(requests.len(), 1 + NETWORK_RETRY_MAX_ATTEMPTS);
    assert!(err.contains("503"), "{err}");
}

#[test]
fn content_range_parser_only_accepts_valid_byte_ranges() {
    assert_eq!(partial_range("bytes 4-9/10"), Some((4, Some(10))));
    assert_eq!(partial_range("bytes 0-0/*"), Some((0, None)));
    assert_eq!(partial_range("bytes 9-4/10"), None);
    assert_eq!(partial_range("bytes 4-9/abc"), None);
    assert_eq!(partial_range("items 4-9/10"), None);
    assert_eq!(partial_range("bytes */10"), None);
    assert_eq!(unsatisfied_total("bytes */10"), Some(10));
    assert_eq!(unsatisfied_total("bytes */*"), None);
    assert_eq!(unsatisfied_total("bytes 0-1/10"), None);
}

#[tokio::test]
async fn fetch_rejects_non_regular_checkpoint_paths_and_symlinks() {
    let client = test_client();
    let dir = tempfile::tempdir().unwrap();

    let dir_part = dir.path().join("dir.part");
    tokio::fs::create_dir(&dir_part).await.unwrap();
    let err = fetch(
        &client,
        "http://127.0.0.1:1/pkg",
        &dir_part,
        TEST_MAX_BYTES,
        |_, _, _| {},
    )
    .await
    .unwrap_err();
    assert!(!err.is_retryable(), "{err}");
    assert!(err.to_string().contains("not a regular file"), "{err}");

    let victim = dir.path().join("victim.txt");
    tokio::fs::write(&victim, b"precious").await.unwrap();

    let link_part = dir.path().join("linked.part");
    let link_created = {
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&victim, &link_part).is_ok()
        }
        #[cfg(windows)]
        {
            std::os::windows::fs::symlink_file(&victim, &link_part).is_ok()
        }
        #[cfg(not(any(unix, windows)))]
        {
            false
        }
    };
    if link_created {
        let err = fetch(
            &client,
            "http://127.0.0.1:1/pkg",
            &link_part,
            TEST_MAX_BYTES,
            |_, _, _| {},
        )
        .await
        .unwrap_err();
        assert!(!err.is_retryable(), "{err}");
        assert_eq!(tokio::fs::read(&victim).await.unwrap(), b"precious");

        let real_part = dir.path().join("real.part");
        tokio::fs::write(&real_part, b"stale").await.unwrap();
        let link_full = beside(&real_part, "full");
        let full_link_ok = {
            #[cfg(unix)]
            {
                std::os::unix::fs::symlink(&victim, &link_full).is_ok()
            }
            #[cfg(windows)]
            {
                std::os::windows::fs::symlink_file(&victim, &link_full).is_ok()
            }
            #[cfg(not(any(unix, windows)))]
            {
                false
            }
        };
        if full_link_ok {
            let (url, handle) = serve(http("200 OK", &[("Content-Length", "7")], b"fresh!!"));
            let err = fetch(&client, &url, &real_part, TEST_MAX_BYTES, |_, _, _| {})
                .await
                .unwrap_err();
            handle.join().unwrap();
            assert!(!err.is_retryable(), "{err}");
            assert_eq!(tokio::fs::read(&victim).await.unwrap(), b"precious");
            assert_eq!(tokio::fs::read(&real_part).await.unwrap(), b"stale");
        }
    }
}
