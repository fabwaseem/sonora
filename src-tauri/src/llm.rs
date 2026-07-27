//! Thin HTTP proxy to llama.cpp server — avoids WebView CORS flakes.
//! Sonora never manages GGUF files; this only forwards OpenAI-compat requests.

use std::collections::HashMap;
use std::time::Duration;

use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmProxyResponse {
    pub status: u16,
    pub headers: HashMap<String, String>,
    pub body: String,
}

#[tauri::command]
pub async fn llm_http_proxy(
    base_url: String,
    method: String,
    path: String,
    body: Option<String>,
    timeout_ms: Option<u64>,
    headers: Option<HashMap<String, String>>,
) -> Result<LlmProxyResponse, String> {
    let base = base_url.trim_end_matches('/');
    let path = if path.starts_with('/') {
        path
    } else {
        format!("/{path}")
    };
    let url = format!("{base}{path}");

    let client = reqwest::Client::builder()
        .timeout(Duration::from_millis(timeout_ms.unwrap_or(60_000)))
        .pool_max_idle_per_host(4)
        .build()
        .map_err(|e| format!("http client: {e}"))?;

    let method = method.to_uppercase();
    let mut req = match method.as_str() {
        "GET" => client.get(&url),
        "POST" => client.post(&url),
        "DELETE" => client.delete(&url),
        other => return Err(format!("unsupported method {other}")),
    };

    if let Some(h) = headers {
        for (k, v) in h {
            req = req.header(k, v);
        }
    }
    if let Some(b) = body {
        req = req.body(b);
    }

    let res = req
        .send()
        .await
        .map_err(|e| format!("llama.cpp unreachable ({e})"))?;

    let status = res.status().as_u16();
    let mut hdrs = HashMap::new();
    for (k, v) in res.headers().iter() {
        if let Ok(val) = v.to_str() {
            hdrs.insert(k.to_string(), val.to_string());
        }
    }
    let body = res
        .text()
        .await
        .map_err(|e| format!("read response: {e}"))?;

    Ok(LlmProxyResponse {
        status,
        headers: hdrs,
        body,
    })
}
