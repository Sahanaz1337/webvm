//! Sahanaz WebVM — reference Rust (axum) verifier for the low-request attestation protocol.
//! Port of src/server/attest.js semantics. Requires:
//!   axum = "0.7"
//!   ed25519-dalek = { version = "2", features = ["pem"] }
//!   sha2 = "0.10"
//!   hmac = "0.12"
//!   base64 = "0.22"
//!   serde_json = "1"
//!   rand = "0.8"
//!
//! Note: reference module (not compiled by CI in this repo; run cargo test in your server project).

use axum::{
    extract::{Request, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use ed25519_dalek::{Signer, SigningKey, Verifier, VerifyingKey};
use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

type HmacSha256 = Hmac<Sha256>;

#[derive(Clone)]
pub struct Policy {
    pub token_ttl_seconds: i64,
    pub weights: Vec<(&'static str, u32)>,
    pub risk_low: u32,
    pub risk_high: u32,
    pub pow_difficulty: u32,
    pub ip_limit_per_min: u32,
}

impl Default for Policy {
    fn default() -> Self {
        Self {
            token_ttl_seconds: 600,
            weights: vec![
                ("webdriver", 30), ("headlessUA", 30), ("plugins", 10),
                ("isTrusted", 15), ("envConsistency", 20), ("cdp", 35),
                ("stealthOverride", 25), ("behaviorEntropy", 25),
            ],
            risk_low: 30,
            risk_high: 60,
            pow_difficulty: 14,
            ip_limit_per_min: 240,
        }
    }
}

pub struct AttestState {
    pub verify_key: VerifyingKey,
    pub sign_key: SigningKey,
    pub hmac_key: Vec<u8>,
    pub policy: Policy,
    buckets: Mutex<std::collections::HashMap<String, (u64, u32)>>,
}

impl AttestState {
    pub fn new(signing_key_bytes: [u8; 32], hmac_key: Vec<u8>, policy: Policy) -> Arc<Self> {
        let sign_key = SigningKey::from_bytes(&signing_key_bytes);
        let verify_key = sign_key.verifying_key();
        Arc::new(Self { verify_key, sign_key, hmac_key, policy, buckets: Mutex::new(std::collections::HashMap::new()) })
    }

    pub fn verify_token(&self, token: &str) -> Option<serde_json::Value> {
        let parts: Vec<&str> = token.split('.').collect();
        if parts.len() != 2 { return None; }
        let sig_bytes = URL_SAFE_NO_PAD.decode(parts[1]).ok()?;
        let sig = ed25519_dalek::Signature::from_slice(&sig_bytes).ok()?;
        self.verify_key.verify(parts[0].as_bytes(), &sig).ok()?;
        let payload = URL_SAFE_NO_PAD.decode(parts[0]).ok()?;
        let v: serde_json::Value = serde_json::from_slice(&payload).ok()?;
        let exp = v.get("exp")?.as_i64()?;
        if now() > exp { return None; }
        Some(v)
    }

    fn issue_token(&self, risk: u32, extra_pow: bool) -> String {
        let now_s = now();
        let payload = serde_json::json!({
            "v": 1, "sid": format!("{:016x}", rand::random::<u64>()),
            "iat": now_s, "exp": now_s + self.policy.token_ttl_seconds,
            "risk": risk, "pow": extra_pow, "jti": format!("{:016x}", rand::random::<u64>())
        });
        let body = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&payload).unwrap());
        let sig = self.sign_key.sign(body.as_bytes());
        format!("{}.{}", body, URL_SAFE_NO_PAD.encode(sig.to_bytes()))
    }

    fn rate_ok(&self, key: &str, limit: u32) -> bool {
        let now_ms = (now() * 1000) as u64;
        let mut m = self.buckets.lock().unwrap();
        let e = m.entry(key.to_string()).or_insert((now_ms, 0));
        if now_ms - e.0 > 60_000 { e.0 = now_ms; e.1 = 0; }
        e.1 += 1;
        e.1 <= limit
    }

    fn score_bits(&self, bits: &serde_json::Value) -> u32 {
        let mut score = 0u32;
        for (name, w) in &self.policy.weights {
            if bits.get(*name).and_then(|b| b.as_i64()).unwrap_or(0) != 0 { score += *w; }
        }
        score
    }

    fn make_challenge(&self) -> String {
        let ts = now().to_string();
        let rnd = format!("{:016x}", rand::random::<u64>());
        let body = format!("{}.{}", ts, rnd);
        let mut mac = HmacSha256::new_from_slice(&self.hmac_key).unwrap();
        mac.update(body.as_bytes());
        let sig = format!("{:x}", mac.finalize().into_bytes());
        format!("{}.{}.{}", ts, rnd, &sig[..32])
    }

    fn verify_pow(&self, challenge: &str, solution: &str) -> bool {
        let parts: Vec<&str> = challenge.split('.').collect();
        if parts.len() != 3 { return false; }
        let body = format!("{}.{}", parts[0], parts[1]);
        let ts: i64 = match parts[0].parse() { Ok(v) => v, Err(_) => return false };
        if now() - ts > 120 || ts > now() + 5 { return false; }
        let mut mac = HmacSha256::new_from_slice(&self.hmac_key).unwrap();
        mac.update(body.as_bytes());
        let exp = format!("{:x}", mac.finalize().into_bytes());
        if exp[..32] != parts[2][..] { return false; }
        let digest = Sha256::digest(format!("{}:{}", challenge, solution).as_bytes());
        let mut zeros = 0u32;
        for b in digest.iter() {
            if *b == 0 { zeros += 8; } else { zeros += b.leading_zeros(); break; }
        }
        zeros >= self.policy.pow_difficulty
    }
}

fn now() -> i64 { SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs() as i64 }

fn header_str<'a>(h: &'a HeaderMap, k: &str) -> Option<&'a str> { h.get(k).and_then(|v| v.to_str().ok()) }

fn cookie_val(h: &HeaderMap, name: &str) -> Option<String> {
    let raw = header_str(h, "cookie")?;
    for part in raw.split(';') {
        let mut kv = part.trim().splitn(2, '=');
        if kv.next()? == name { return kv.next().map(|s| s.to_string()); }
    }
    None
}

fn with_cookie(mut resp: Response, token: &str, ttl: i64) -> Response {
    let c = format!("__sa_t={}; Path=/; HttpOnly; SameSite=Lax; Max-Age={}", token, ttl);
    if let Ok(hv) = HeaderValue::from_str(&c) { resp.headers_mut().append(header::SET_COOKIE, hv); }
    resp
}

pub async fn middleware(State(st): State<Arc<AttestState>>, req: Request, next: Next) -> Response {
    let ip = header_str(req.headers(), "x-forwarded-for").unwrap_or("unknown").to_string();
    if !st.rate_ok(&format!("ip:{}", ip), st.policy.ip_limit_per_min) {
        return (StatusCode::TOO_MANY_REQUESTS, String::from("{\"error\":\"rate_limited\"}")).into_response();
    }
    if let Some(tok) = cookie_val(req.headers(), "__sa_t") {
        if let Some(claims) = st.verify_token(&tok) {
            let risk = claims.get("risk").and_then(|r| r.as_u64()).unwrap_or(0) as u32;
            if risk >= st.policy.risk_high {
                // server-side decoy path (no error leak)
                return (StatusCode::OK, [(header::CONTENT_TYPE, "application/json")], String::from("{\"data\":null}")).into_response();
            }
            return next.run(req).await;
        }
    }

    let attest = header_str(req.headers(), "x-sa-attest")
        .or_else(|| header_str(req.headers(), "X-SA-Attest")).map(|s| s.to_string());
    if let Some(a) = attest {
        if let Ok(raw) = base64::engine::general_purpose::STANDARD.decode(a.replace('-', "+").replace('_', "/")) {
            if let Ok(obj) = serde_json::from_slice::<serde_json::Value>(&raw) {
                let bits = obj.get("b").cloned().unwrap_or(serde_json::json!({}));
                let score = st.score_bits(&bits); // server recompute, ignore client score
                if score >= st.policy.risk_high {
                    let ch = st.make_challenge();
                    let body = format!("{{\"challenge\":\"{}\",\"difficulty\":{}}}", ch, st.policy.pow_difficulty);
                    let mut resp = (StatusCode::from_u16(428).unwrap(), [(header::CONTENT_TYPE, "application/json")], body).into_response();
                    if let Ok(v) = HeaderValue::from_str(&ch) { resp.headers_mut().insert("x-sa-challenge", v); }
                    return resp;
                }
                if score < st.policy.risk_low {
                    let tok = st.issue_token(score, false);
                    let resp = (StatusCode::OK, String::from("{\"ok\":true}")).into_response();
                    return with_cookie(resp, &tok, st.policy.token_ttl_seconds);
                }
            }
        }
    }

    let ch_hdr = header_str(req.headers(), "x-sa-challenge").map(|s| s.to_string());
    let pow_hdr = header_str(req.headers(), "x-sa-pow").map(|s| s.to_string());
    if let (Some(ch), Some(sol)) = (ch_hdr, pow_hdr) {
        if st.verify_pow(&ch, &sol) {
            let tok = st.issue_token(0, true);
            let resp = (StatusCode::OK, String::from("{\"ok\":true}")).into_response();
            return with_cookie(resp, &tok, st.policy.token_ttl_seconds);
        }
        return (StatusCode::FORBIDDEN, String::from("{\"error\":\"bad_pow\"}")).into_response();
    }

    next.run(req).await
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_sign_verify_and_tamper() {
        let st = AttestState::new([7u8; 32], b"secret".to_vec(), Policy::default());
        let tok = st.issue_token(5, false);
        assert!(st.verify_token(&tok).is_some());
        let mut bad = tok.clone();
        let idx = bad.len() - 3;
        bad.replace_range(idx..idx + 1, if &bad[idx..idx + 1] == "A" { "B" } else { "A" });
        assert!(st.verify_token(&bad).is_none());
    }

    #[test]
    fn pow_roundtrip_and_bad_solution() {
        let st = AttestState::new([9u8; 32], b"secret".to_vec(), Policy::default());
        let ch = st.make_challenge();
        let mut sol = String::new();
        for i in 0u64..2_000_000 {
            let cand = i.to_string();
            let digest = Sha256::digest(format!("{}:{}", ch, cand).as_bytes());
            if digest[0] == 0 {
                sol = cand;
                break;
            }
        }
        // policy difficulty 14 (~64 avg hashes) so difficulty 14 satisfied by digest[0]==0 (8 bits) usually; verify with full check
        if st.verify_pow(&ch, &sol) {
            assert!(true);
        } else {
            // find full difficulty solution
            let mut found = false;
            for i in 0u64..5_000_000 {
                let cand = i.to_string();
                let digest = Sha256::digest(format!("{}:{}", ch, cand).as_bytes());
                let mut zeros = 0u32;
                for b in digest.iter() { if *b == 0 { zeros += 8; } else { zeros += b.leading_zeros(); break; } }
                if zeros >= st.policy.pow_difficulty { sol = cand; found = true; break; }
            }
            assert!(found);
            assert!(st.verify_pow(&ch, &sol));
        }
        assert!(!st.verify_pow(&ch, "definitely-wrong-solution-xyz"));
    }

    #[test]
    fn server_recomputes_score_from_bits() {
        let st = AttestState::new([3u8; 32], b"secret".to_vec(), Policy::default());
        let bits = serde_json::json!({"webdriver": 1, "headlessUA": 1});
        assert_eq!(st.score_bits(&bits), 60);
        assert!(st.score_bits(&bits) >= st.policy.risk_high - 1);
    }

    #[test]
    fn axum_middleware_compiles_and_is_usable() {
        let _mw = middleware;
    }
}
