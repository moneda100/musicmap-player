//! Artist discovery: a Musicroamer-style related-artist map and Gnoosic-style
//! suggestions. Deezer's public API enriches results when online; the bundled
//! genre map and local library keep both features usable offline.

use std::collections::{HashMap, HashSet};
use std::sync::RwLock;
use std::time::Duration;

use mpp_core::genres::GenreMap;
use mpp_core::model::Track;
use mpp_core::trackkey::normalize_text;
use serde::Serialize;

use crate::api::GenreRef;

const DEEZER_API: &str = "https://api.deezer.com";
const DEEZER_TIMEOUT: Duration = Duration::from_secs(3);
const MAX_RELATED: usize = 12;
const MAX_LOCAL_TRACKS: usize = 30;
const MAX_LIKES: usize = 5;
const REMOTE_SEEDS: usize = 4;
const NO_RESULTS: &str = "sin resultados";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtistCard {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub genre: Option<GenreRef>,
    pub local_count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtistExplore {
    pub query: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
    pub source: String,
    pub genres: Vec<GenreRef>,
    pub local_count: usize,
    pub local_tracks: Vec<Track>,
    pub related: Vec<ArtistCard>,
    pub note: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtistSuggestions {
    pub source: String,
    pub items: Vec<ArtistCard>,
    pub note: String,
}

/// Compact per-command snapshot of the library so network awaits never hold a
/// library lock.
#[derive(Debug, Default)]
pub struct LibStats {
    counts: HashMap<String, usize>,
    tags: HashMap<String, String>,
}

impl LibStats {
    pub fn build(library: &[Track]) -> Self {
        let mut counts: HashMap<String, usize> = HashMap::new();
        let mut tags: HashMap<String, String> = HashMap::new();
        for t in library {
            let key = normalize_text(&t.artist);
            if key.is_empty() {
                continue;
            }
            *counts.entry(key.clone()).or_insert(0) += 1;
            if !t.genre.trim().is_empty() {
                tags.entry(key).or_insert_with(|| t.genre.clone());
            }
        }
        Self { counts, tags }
    }

    pub fn count(&self, artist: &str) -> usize {
        self.counts.get(&normalize_text(artist)).copied().unwrap_or(0)
    }

    pub fn genre_ids(&self, map: &GenreMap, artist: &str) -> Vec<String> {
        let mut out = map.genres_for_artist(artist);
        if let Some(tag) = self.tags.get(&normalize_text(artist)) {
            for id in map.genres_from_tag(tag) {
                if !out.contains(&id) {
                    out.push(id);
                }
            }
        }
        out
    }
}

fn genre_ref(map: &GenreMap, id: &str) -> Option<GenreRef> {
    map.get(id).map(|g| GenreRef { id: g.id.clone(), name: g.name.clone(), family: g.family.clone() })
}

fn card_for(map: &GenreMap, stats: &LibStats, name: String, image: Option<String>, reason: Option<String>) -> ArtistCard {
    let genre = stats.genre_ids(map, &name).first().and_then(|id| genre_ref(map, id));
    let local_count = stats.count(&name);
    ArtistCard { name, image, genre, local_count, reason }
}

pub fn local_tracks(library: &[Track], artist: &str, limit: usize) -> Vec<Track> {
    let key = normalize_text(artist);
    if key.is_empty() {
        return Vec::new();
    }
    library
        .iter()
        .filter(|t| normalize_text(&t.artist) == key)
        .take(limit)
        .cloned()
        .collect()
}

pub fn library_artists(map: &GenreMap, library: &[Track], limit: usize) -> Vec<ArtistCard> {
    let mut stats: HashMap<String, (String, usize, String)> = HashMap::new();
    for t in library {
        let key = normalize_text(&t.artist);
        if key.is_empty() {
            continue;
        }
        let entry = stats.entry(key).or_insert_with(|| (t.artist.trim().to_string(), 0, String::new()));
        entry.1 += 1;
        if entry.2.is_empty() && !t.genre.trim().is_empty() {
            entry.2 = t.genre.clone();
        }
    }
    let mut list: Vec<ArtistCard> = stats
        .into_values()
        .map(|(name, local_count, tag)| {
            let genre = map
                .genres_for_artist(&name)
                .into_iter()
                .chain(map.genres_from_tag(&tag))
                .next()
                .and_then(|id| genre_ref(map, &id));
            ArtistCard { name, image: None, genre, local_count, reason: None }
        })
        .collect();
    list.sort_by(|a, b| {
        b.local_count
            .cmp(&a.local_count)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    list.truncate(limit);
    list
}

fn push_related(
    map: &GenreMap,
    stats: &LibStats,
    out: &mut Vec<ArtistCard>,
    seen: &mut HashSet<String>,
    name: &str,
    genre_id: &str,
) {
    if out.len() >= MAX_RELATED {
        return;
    }
    let key = normalize_text(name);
    if key.is_empty() || !seen.insert(key) {
        return;
    }
    out.push(ArtistCard {
        name: name.trim().to_string(),
        image: None,
        genre: genre_ref(map, genre_id),
        local_count: stats.count(name),
        reason: None,
    });
}

/// Offline fallback: artists from the same genre and its closest neighbors.
fn local_related(map: &GenreMap, stats: &LibStats, artist: &str) -> Vec<ArtistCard> {
    let mut out = Vec::new();
    let mut seen: HashSet<String> = HashSet::from([normalize_text(artist)]);
    for gid in stats.genre_ids(map, artist) {
        let mut genre_ids = vec![gid.clone()];
        genre_ids.extend(map.similar_genres(&gid).into_iter().map(|n| n.id));
        for id in genre_ids {
            let Some(g) = map.get(&id) else { continue };
            for name in &g.artists {
                push_related(map, stats, &mut out, &mut seen, name, &g.id);
            }
            if out.len() >= MAX_RELATED {
                break;
            }
        }
        if out.len() >= MAX_RELATED {
            break;
        }
    }
    out
}

#[derive(Debug, Clone)]
struct DeezerArtist {
    id: u64,
    name: String,
    image: Option<String>,
}

fn parse_deezer_artists(value: &serde_json::Value, max: usize) -> Vec<DeezerArtist> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let Some(items) = value.get("data").and_then(|d| d.as_array()) else {
        return out;
    };
    for item in items {
        let Some(name) = item.get("name").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()) else {
            continue;
        };
        let id = item
            .get("id")
            .and_then(|v| v.as_u64().or_else(|| v.as_str().and_then(|s| s.parse().ok())))
            .unwrap_or(0);
        let image = ["picture_medium", "picture_big", "picture_small"]
            .iter()
            .find_map(|key| item.get(*key).and_then(|v| v.as_str()).map(str::to_string).filter(|s| !s.is_empty()));
        if !seen.insert(normalize_text(name)) {
            continue;
        }
        out.push(DeezerArtist { id, name: name.to_string(), image });
        if out.len() >= max {
            break;
        }
    }
    out
}

async fn deezer_json(
    client: &reqwest::Client,
    path: &str,
    params: &[(&str, &str)],
) -> Result<serde_json::Value, String> {
    let url = format!("{}{}", DEEZER_API, path);
    let resp = client
        .get(&url)
        .query(params)
        .timeout(DEEZER_TIMEOUT)
        .header(reqwest::header::USER_AGENT, "MusicMapPlayer/0.1")
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("Deezer {}", resp.status()));
    }
    let value: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    if let Some(err) = value.get("error") {
        let msg = err.get("message").and_then(|m| m.as_str()).unwrap_or("error");
        return Err(format!("Deezer: {}", msg));
    }
    Ok(value)
}

async fn fetch_artist_related(
    client: &reqwest::Client,
    query: &str,
    limit: usize,
) -> Result<(DeezerArtist, Vec<DeezerArtist>), String> {
    let search = deezer_json(client, "/search/artist", &[("q", query), ("limit", "1")]).await?;
    let Some(found) = parse_deezer_artists(&search, 1).into_iter().find(|a| a.id != 0) else {
        return Err(NO_RESULTS.into());
    };
    let limit_s = limit.to_string();
    let related = deezer_json(client, &format!("/artist/{}/related", found.id), &[("limit", limit_s.as_str())]).await?;
    let rels = parse_deezer_artists(&related, limit)
        .into_iter()
        .filter(|a| normalize_text(&a.name) != normalize_text(&found.name))
        .collect();
    Ok((found, rels))
}

pub async fn explore(
    client: &reqwest::Client,
    map: &GenreMap,
    library: &RwLock<Vec<Track>>,
    artist: &str,
) -> Result<ArtistExplore, String> {
    let query = artist.trim();
    if query.is_empty() {
        return Err("Escribe un nombre de artista".into());
    }
    let stats = library.read().map(|lib| LibStats::build(&lib)).unwrap_or_default();
    let query_tracks = library.read().map(|lib| local_tracks(&lib, query, MAX_LOCAL_TRACKS)).unwrap_or_default();
    let mut out = ArtistExplore {
        query: query.to_string(),
        name: query.to_string(),
        image: None,
        source: "local".into(),
        genres: stats.genre_ids(map, query).iter().filter_map(|id| genre_ref(map, id)).collect(),
        local_count: stats.count(query),
        local_tracks: query_tracks,
        related: Vec::new(),
        note: String::new(),
    };

    match fetch_artist_related(client, query, MAX_RELATED).await {
        Ok((found, rels)) if !rels.is_empty() => {
            out.name = found.name.clone();
            out.image = found.image.clone();
            let mut seen: HashSet<String> = HashSet::from([normalize_text(query), normalize_text(&found.name)]);
            for r in rels {
                if !seen.insert(normalize_text(&r.name)) {
                    continue;
                }
                out.related.push(card_for(map, &stats, r.name, r.image, None));
            }
            if !out.related.is_empty() {
                out.source = "deezer".into();
                if normalize_text(&found.name) != normalize_text(query) {
                    if out.local_count == 0 {
                        if let Ok(lib) = library.read() {
                            let tracks = local_tracks(&lib, &found.name, MAX_LOCAL_TRACKS);
                            if !tracks.is_empty() {
                                out.local_tracks = tracks;
                                out.local_count = stats.count(&found.name);
                            }
                        }
                    }
                    if out.genres.is_empty() {
                        out.genres = stats
                            .genre_ids(map, &found.name)
                            .iter()
                            .filter_map(|id| genre_ref(map, id))
                            .collect();
                    }
                }
            }
        }
        Ok(_) => {
            out.note = "No se encontró en Deezer; usando el mapa local.".into();
        }
        Err(e) if e == NO_RESULTS => {
            out.note = "No se encontró en Deezer; usando el mapa local.".into();
        }
        Err(_) => {
            out.note = "Deezer no está disponible; usando el mapa local.".into();
        }
    }
    if out.source == "local" && out.related.is_empty() {
        out.related = local_related(map, &stats, query);
    }
    Ok(out)
}

#[derive(Debug, Clone)]
struct Scored {
    name: String,
    image: Option<String>,
    score: f64,
    reason: String,
    best: f64,
}

fn add_score(
    scores: &mut HashMap<String, Scored>,
    name: &str,
    image: Option<&str>,
    weight: f64,
    reason: &str,
    liked: &HashSet<String>,
    disliked: &HashSet<String>,
) -> bool {
    let key = normalize_text(name);
    if key.is_empty() || liked.contains(&key) || disliked.contains(&key) {
        return false;
    }
    let item = scores.entry(key).or_insert_with(|| Scored {
        name: name.trim().to_string(),
        image: None,
        score: 0.0,
        reason: reason.to_string(),
        best: 0.0,
    });
    item.score += weight;
    if item.image.is_none() {
        item.image = image.map(str::to_string);
    }
    if weight > item.best {
        item.best = weight;
        item.reason = reason.to_string();
    }
    true
}

fn local_scores(
    map: &GenreMap,
    stats: &LibStats,
    likes: &[String],
    liked: &HashSet<String>,
    disliked: &HashSet<String>,
) -> HashMap<String, Scored> {
    let mut scores: HashMap<String, Scored> = HashMap::new();
    for seed in likes {
        for (gi, gid) in stats.genre_ids(map, seed).iter().enumerate() {
            let Some(g) = map.get(gid) else { continue };
            let base = if gi == 0 { 3.0 } else { 2.0 };
            let reason = format!("{} · te gusta {}", g.name, seed);
            for artist in &g.artists {
                add_score(&mut scores, artist, None, base, &reason, liked, disliked);
            }
            for neighbor in map.similar_genres(gid) {
                let weight = match neighbor.kind.as_str() {
                    "child" => 1.4,
                    "parent" => 1.0,
                    _ => 0.7,
                };
                let reason = format!("{} · te gusta {}", neighbor.name, seed);
                if let Some(ng) = map.get(&neighbor.id) {
                    for artist in &ng.artists {
                        add_score(&mut scores, artist, None, weight, &reason, liked, disliked);
                    }
                }
            }
        }
    }
    scores
}

fn disliked_genre_ids(map: &GenreMap, stats: &LibStats, dislikes: &[String]) -> HashSet<String> {
    let mut out = HashSet::new();
    for seed in dislikes {
        for gid in stats.genre_ids(map, seed) {
            out.insert(gid.clone());
            for neighbor in map.similar_genres(&gid) {
                out.insert(neighbor.id);
            }
        }
    }
    out
}

pub async fn suggestions(
    client: &reqwest::Client,
    map: &GenreMap,
    library: &RwLock<Vec<Track>>,
    likes: &[String],
    dislikes: &[String],
) -> ArtistSuggestions {
    let mut likes_clean: Vec<String> = Vec::new();
    let mut seen_likes = HashSet::new();
    for like in likes {
        let name = like.trim();
        let key = normalize_text(name);
        if !key.is_empty() && seen_likes.insert(key) {
            likes_clean.push(name.to_string());
        }
        if likes_clean.len() >= MAX_LIKES {
            break;
        }
    }
    if likes_clean.is_empty() {
        return ArtistSuggestions { source: "local".into(), items: Vec::new(), note: String::new() };
    }
    let liked_norm: HashSet<String> = likes_clean.iter().map(|s| normalize_text(s)).collect();
    let disliked_norm: HashSet<String> =
        dislikes.iter().map(|s| normalize_text(s)).filter(|s| !s.is_empty()).collect();
    let stats = library.read().map(|lib| LibStats::build(&lib)).unwrap_or_default();

    let mut scores = local_scores(map, &stats, &likes_clean, &liked_norm, &disliked_norm);
    let local_used = !scores.is_empty();

    let mut remote_any = false;
    let mut remote_failed = false;
    let started = std::time::Instant::now();
    for seed in likes_clean.iter().take(REMOTE_SEEDS) {
        // Keep the suggestion list responsive when Deezer is slow or offline.
        if started.elapsed() > Duration::from_secs(5) {
            remote_failed = true;
            break;
        }
        match fetch_artist_related(client, seed, 10).await {
            Ok((_, rels)) => {
                for (i, rel) in rels.into_iter().enumerate() {
                    let weight = 4.0 - 0.25 * i as f64;
                    let reason = format!("Similar a {}", seed);
                    if add_score(&mut scores, &rel.name, rel.image.as_deref(), weight, &reason, &liked_norm, &disliked_norm) {
                        remote_any = true;
                    }
                }
            }
            Err(e) if e == NO_RESULTS => {}
            Err(_) => remote_failed = true,
        }
    }

    let disliked_genres = disliked_genre_ids(map, &stats, dislikes);
    if !disliked_genres.is_empty() {
        for item in scores.values_mut() {
            if stats.genre_ids(map, &item.name).iter().any(|g| disliked_genres.contains(g)) {
                item.score -= 2.0;
            }
        }
    }

    let mut ranked: Vec<Scored> = scores.into_values().filter(|s| s.score > 0.0).collect();
    ranked.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| stats.count(&b.name).cmp(&stats.count(&a.name)))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    ranked.truncate(MAX_RELATED);
    let items: Vec<ArtistCard> = ranked
        .into_iter()
        .map(|s| {
            let genre = stats.genre_ids(map, &s.name).first().and_then(|id| genre_ref(map, id));
            let local_count = stats.count(&s.name);
            ArtistCard { name: s.name, image: s.image, genre, local_count, reason: Some(s.reason) }
        })
        .collect();

    let source = match (remote_any, local_used) {
        (true, true) => "deezer+local",
        (true, false) => "deezer",
        _ => "local",
    };
    let note = if items.is_empty() {
        if remote_failed {
            "Deezer no está disponible y no hay coincidencias en el mapa local.".into()
        } else {
            "Sin sugerencias nuevas. Prueba con otros artistas o añade más semillas.".into()
        }
    } else if remote_failed && remote_any {
        "Deezer falló en parte; se combinaron resultados con el mapa local.".into()
    } else {
        String::new()
    };
    ArtistSuggestions { source: source.into(), items, note }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn track(artist: &str, genre: &str) -> Track {
        Track::local(format!("/m/{}-{}.mp3", artist, genre), "Song".into(), artist.into(), String::new(), genre.into(), 100.0)
    }

    #[test]
    fn parses_deezer_lists_and_dedupes() {
        let value: serde_json::Value = serde_json::from_str(
            r#"{"data":[{"id":399,"name":"Radiohead","picture_medium":"https://img/a.jpg"},{"id":27,"name":"Daft Punk"},{"id":1,"name":"radiohead","picture_big":"https://img/b.jpg"}]}"#,
        )
        .unwrap();
        let list = parse_deezer_artists(&value, 5);
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].id, 399);
        assert_eq!(list[0].image.as_deref(), Some("https://img/a.jpg"));
        assert!(list[1].image.is_none());
    }

    #[test]
    fn local_library_artists_are_counted_sorted_and_tagged() {
        let map = GenreMap::load();
        let library = vec![
            track("Daft Punk", "House"),
            track("Unknown Act", "Rock"),
            track("Unknown Act", "Rock"),
        ];
        let list = library_artists(&map, &library, 10);
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].name, "Unknown Act");
        assert_eq!(list[0].local_count, 2);
        assert_eq!(list[0].genre.as_ref().map(|g| g.id.as_str()), Some("rock"));
        let daft = list.iter().find(|a| a.name == "Daft Punk").unwrap();
        assert_eq!(daft.genre.as_ref().map(|g| g.id.as_str()), Some("house"));
    }

    #[test]
    fn local_related_excludes_the_artist_itself() {
        let map = GenreMap::load();
        let library = vec![track("Daft Punk", "House")];
        let stats = LibStats::build(&library);
        let related = local_related(&map, &stats, "Daft Punk");
        assert!(!related.is_empty());
        assert!(related.iter().all(|a| normalize_text(&a.name) != "daft punk"));
        assert!(related.iter().any(|a| a.name == "Frankie Knuckles" || a.name == "Larry Heard"));
    }

    #[test]
    fn local_suggestions_skip_likes_dislikes_and_penalize_disliked_genres() {
        let map = GenreMap::load();
        let library = vec![track("Daft Punk", "House")];
        let stats = LibStats::build(&library);
        let likes = vec!["Daft Punk".to_string()];
        let dislikes = vec!["Frankie Knuckles".to_string()];
        let liked: HashSet<String> = likes.iter().map(|s| normalize_text(s)).collect();
        let disliked: HashSet<String> = dislikes.iter().map(|s| normalize_text(s)).collect();
        let mut scores = local_scores(&map, &stats, &likes, &liked, &disliked);
        assert!(!scores.is_empty());
        assert!(!scores.contains_key(&normalize_text("Daft Punk")));
        assert!(!scores.contains_key(&normalize_text("Frankie Knuckles")));
        let larry = normalize_text("Larry Heard");
        let before = scores.get(&larry).expect("same-genre artist should be suggested").score;

        let disliked_genres = disliked_genre_ids(&map, &stats, &dislikes);
        for item in scores.values_mut() {
            if stats.genre_ids(&map, &item.name).iter().any(|g| disliked_genres.contains(g)) {
                item.score -= 2.0;
            }
        }
        assert!((scores[&larry].score - (before - 2.0)).abs() < 1e-9);
    }
}
