//! LRC parsing and active-line lookup (priority: embedded → LRCLIB → lyrics.ovh).

use crate::model::{LyricLine, Lyrics};

/// Parse `[mm:ss]`, `[mm:ss.xx]` and `[m:ss.xx]` lines, sorted by timestamp.
pub fn parse_lrc(content: &str) -> Vec<LyricLine> {
    let mut lines = Vec::new();
    for raw in content.lines() {
        let line = raw.trim();
        if !line.starts_with('[') {
            continue;
        }
        let Some(end) = line.find(']') else { continue };
        let stamp = &line[1..end];
        let Some((min_raw, sec_raw)) = stamp.split_once(':') else { continue };
        let Ok(min) = min_raw.parse::<i64>() else { continue };
        let sec_norm = sec_raw.replace(',', ".");
        let Ok(sec) = sec_norm.parse::<f64>() else { continue };
        if !(0.0..60.0).contains(&sec) || min < 0 {
            continue;
        }
        let ts = min * 60_000 + (sec * 1000.0).round() as i64;
        let text = line[end + 1..].trim().to_string();
        lines.push(LyricLine { timestamp_ms: ts, text });
    }
    lines.sort_by_key(|l| l.timestamp_ms);
    lines
}

/// Last line whose timestamp is <= position; -1 before the first or when empty.
pub fn active_line_index(lines: &[LyricLine], position_ms: i64) -> i32 {
    let mut active = -1;
    for (i, line) in lines.iter().enumerate() {
        if line.timestamp_ms <= position_ms {
            active = i as i32;
        } else {
            break;
        }
    }
    active
}

pub fn lyrics_from_lrc(content: &str, source: &str) -> Lyrics {
    let lines = parse_lrc(content);
    let synced = !lines.is_empty();
    Lyrics {
        plain: if synced {
            lines.iter().map(|l| l.text.clone()).collect::<Vec<_>>().join("\n")
        } else {
            content.trim().to_string()
        },
        lines,
        synced,
        source: source.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_mixed_timestamps() {
        let lines = parse_lrc("[00:12]Primera\n[00:15.5]Segunda\n[1:05.25]Tercera");
        assert_eq!(lines.len(), 3);
        assert_eq!(lines[0].timestamp_ms, 12000);
        assert_eq!(lines[1].timestamp_ms, 15500);
        assert_eq!(lines[2].timestamp_ms, 65250);
    }

    #[test]
    fn active_line_edge_cases() {
        let lines = parse_lrc("[00:00]a\n[00:05]b\n[00:10]c");
        assert_eq!(active_line_index(&lines, -1), -1);
        assert_eq!(active_line_index(&lines, 0), 0);
        assert_eq!(active_line_index(&lines, 4999), 0);
        assert_eq!(active_line_index(&lines, 5000), 1);
        assert_eq!(active_line_index(&lines, 9999), 1);
        assert_eq!(active_line_index(&lines, 10000), 2);
        assert_eq!(active_line_index(&[], 100), -1);
    }

    #[test]
    fn plain_lyrics_are_not_synced() {
        let l = lyrics_from_lrc("Solo texto\nsegunda linea", "lyrics.ovh");
        assert!(!l.synced);
        assert_eq!(l.plain, "Solo texto\nsegunda linea");
        assert!(l.lines.is_empty());
    }
}
