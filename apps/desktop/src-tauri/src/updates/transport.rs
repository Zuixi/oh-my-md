use std::time::Duration;

pub(super) const UPDATER_CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
pub(super) const UPDATER_READ_TIMEOUT: Duration = Duration::from_secs(30);
pub(crate) const MAX_UPDATE_REDIRECTS: usize = 10;
const UPDATER_USER_AGENT: &str = concat!("oh-my-md/", env!("CARGO_PKG_VERSION"));

pub(crate) fn ensure_crypto_provider() {
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
}

pub(crate) fn check_redirect(previous: &[url::Url], next: &url::Url) -> Result<(), &'static str> {
    if previous.len() >= MAX_UPDATE_REDIRECTS {
        return Err("too many redirects");
    }
    if previous.iter().any(|url| url.scheme() == "https") && next.scheme() != "https" {
        return Err("refusing insecure redirect from https");
    }
    Ok(())
}

pub(crate) fn update_redirect_policy() -> reqwest::redirect::Policy {
    reqwest::redirect::Policy::custom(|attempt| {
        match check_redirect(attempt.previous(), attempt.url()) {
            Ok(()) => attempt.follow(),
            Err(reason) => attempt.error(reason),
        }
    })
}

pub(super) fn download_client() -> Result<reqwest::Client, String> {
    ensure_crypto_provider();
    reqwest::Client::builder()
        .user_agent(UPDATER_USER_AGENT)
        .connect_timeout(UPDATER_CONNECT_TIMEOUT)
        .read_timeout(UPDATER_READ_TIMEOUT)
        .redirect(update_redirect_policy())
        .build()
        .map_err(|error| format!("failed to build update HTTP client: {error}"))
}

pub(crate) fn validate_download_url(url: &url::Url) -> Result<(), String> {
    if url.scheme() != "https" {
        return Err(format!(
            "refusing insecure update download URL scheme: {}",
            url.scheme()
        ));
    }
    if url.host_str().is_none() {
        return Err("update download URL is missing a host".to_string());
    }
    Ok(())
}

pub(crate) fn parse_endpoints(raw: &[serde_json::Value]) -> Result<Vec<url::Url>, String> {
    let mut endpoints = Vec::with_capacity(raw.len());
    for entry in raw {
        let text = entry
            .as_str()
            .ok_or_else(|| "updater endpoint must be a string".to_string())?;
        let parsed = url::Url::parse(text)
            .map_err(|error| format!("invalid updater endpoint {text}: {error}"))?;
        if parsed.scheme() != "https" {
            return Err(format!("updater endpoint must use https: {text}"));
        }
        if parsed.host_str().is_none() {
            return Err(format!("updater endpoint is missing a host: {text}"));
        }
        endpoints.push(parsed);
    }
    if endpoints.is_empty() {
        return Err("updater endpoints are not configured".to_string());
    }
    Ok(endpoints)
}

fn configured_endpoints(app: &tauri::AppHandle) -> Result<Vec<url::Url>, String> {
    let raw = app
        .config()
        .plugins
        .0
        .get("updater")
        .and_then(|value| value.get("endpoints"))
        .and_then(serde_json::Value::as_array)
        .ok_or_else(|| "updater endpoints are not configured".to_string())?;
    parse_endpoints(raw)
}

pub(super) fn build_updater(
    app: &tauri::AppHandle,
) -> Result<tauri_plugin_updater::Updater, String> {
    use tauri_plugin_updater::UpdaterExt;
    ensure_crypto_provider();
    let endpoints = configured_endpoints(app)?;
    app.updater_builder()
        .configure_client(|builder| {
            builder
                .user_agent(UPDATER_USER_AGENT)
                .connect_timeout(UPDATER_CONNECT_TIMEOUT)
                .read_timeout(UPDATER_READ_TIMEOUT)
                .redirect(update_redirect_policy())
        })
        .endpoints(endpoints)
        .map_err(|error| format!("invalid updater endpoints: {error}"))?
        .build()
        .map_err(|error| format!("failed to build updater: {error}"))
}
