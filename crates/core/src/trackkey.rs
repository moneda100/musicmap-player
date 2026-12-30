//! Stable cross-device track identity. Rule-for-rule port of Python `core/mapper.py`.

use sha1::{Digest, Sha1};
use unicode_normalization::UnicodeNormalization;

/// Lowercase, strip accents, replace punctuation with spaces, collapse whitespace.
pub fn normalize_text(text: &str) -> String {
    let decomposed: String = text.nfkd().collect();
    let stripped: String = decomposed
        .chars()
        .filter(|c| !unicode_normalization::char::is_combining_mark(*c))
        .flat_map(|c| match c {
            'ß' | 'ẞ' => vec!['s', 's'],
            _ => c.to_lowercase().collect(),
        })
        .map(|c| if c.is_alphanumeric() || c == '_' || c.is_whitespace() { c } else { ' ' })
        .collect();
    stripped.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Round to whole seconds using banker's rounding, like Python `round()`.
pub fn round_duration(duration: f64) -> i64 {
    if !duration.is_finite() || duration <= 0.0 {
        return 0;
    }
    duration.round_ties_even() as i64
}

pub fn local_fingerprint(title: &str, artist: &str, duration: f64) -> String {
    let payload = format!(
        "{}|{}|{}",
        normalize_text(title),
        normalize_text(artist),
        round_duration(duration)
    );
    let mut hasher = Sha1::new();
    hasher.update(payload.as_bytes());
    let digest = hasher.finalize();
    digest.iter().map(|b| format!("{:02x}", b)).collect()
}

pub fn local_track_key(title: &str, artist: &str, duration: f64) -> String {
    format!("local:{}", local_fingerprint(title, artist, duration))
}

pub fn youtube_track_key(video_id: &str) -> Option<String> {
    if video_id.is_empty() {
        None
    } else {
        Some(format!("yt:{}", video_id.trim_start_matches("yt:")))
    }
}

pub fn is_youtube_key(key: &str) -> bool {
    key.starts_with("yt:")
}

pub fn is_local_key(key: &str) -> bool {
    key.starts_with("local:")
}

/// Mirrors Python `track_key_for`: YouTube tracks use their video id, locals the fingerprint.
pub fn track_key_for(source: &str, id: &str, title: &str, artist: &str, duration: f64) -> String {
    if source == "youtube" && !id.is_empty() {
        youtube_track_key(id).unwrap_or_default()
    } else {
        local_track_key(title, artist, duration)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_matches_python_cases() {
        assert_eq!(normalize_text("Café Tacvba!"), "cafe tacvba");
        assert_eq!(normalize_text("  MúLTIPLE   Espacios "), "multiple espacios");
        assert_eq!(normalize_text("UPPER lower"), normalize_text("upper LOWER"));
        assert_eq!(normalize_text(""), "");
    }

    #[test]
    fn rounding_matches_python() {
        assert_eq!(round_duration(180.4), 180);
        assert_eq!(round_duration(180.6), 181);
        assert_eq!(round_duration(0.0), 0);
        assert_eq!(round_duration(2.5), 2); // banker's rounding
        assert_eq!(round_duration(3.5), 4);
    }

    #[test]
    fn fingerprint_is_stable_across_variations() {
        let a = local_fingerprint("Café Tacvba", "Kaseba", 180.0);
        let b = local_fingerprint("CAFE  TACVBA", "kaseba!", 180.4);
        assert_eq!(a, b);
        assert_ne!(
            local_fingerprint("Canción A", "Artista", 180.0),
            local_fingerprint("Canción B", "Artista", 180.0)
        );
    }

    #[test]
    fn prefixes_and_youtube_keys() {
        assert!(local_track_key("a", "b", 1.0).starts_with("local:"));
        assert_eq!(youtube_track_key("xyz").as_deref(), Some("yt:xyz"));
        assert_eq!(youtube_track_key("yt:xyz").as_deref(), Some("yt:xyz"));
        assert_eq!(youtube_track_key(""), None);
        assert_eq!(
            track_key_for("youtube", "vid1", "T", "A", 10.0),
            "yt:vid1"
        );
    }

    /// Golden vectors produced by the original Python mapper.
    #[test]
    fn golden_vectors_from_python() {
        assert_eq!(normalize_text("Straße & Roll!"), "strasse roll");
        assert_eq!(
            local_track_key("Café Tacvba", "Kaseba", 180.0),
            "local:a79f356d9ead4e6944fdd62b12a6a0fe070fa1e5"
        );
        assert_eq!(
            local_track_key("Canción A", "Artista", 180.0),
            "local:a40dd0a53ed8c79dd5c7d05e6765578f706949c1"
        );
        assert_eq!(
            local_fingerprint("  MúLTIPLE   Espacios ", "x", 61.5),
            "094197b35c1f09ec40966941d80612186b8d7096"
        );
    }
}
